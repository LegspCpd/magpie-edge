/**
 * The masking page's reads: what is allowed through, and a preview.
 *
 * `internal/gui/assets/plugins/redact/` is the page; masking itself is the
 * `redact` plugin in `plugins.ts`, which runs on every request when the
 * operator turns it on. The page's allow list and its preview are answered
 * here from the same patterns, so a preview shows what a request would carry.
 */
import { json, readJson } from "./http.js";
import { allowWords, maskText, ruleWords } from "./plugins.js";
import { loadSettings } from "./ui.js";
import { saveSettings } from "./settings.js";
import type { Env } from "./types.js";

export async function maskingRoute(action: string, req: Request, env: Env, isAdmin: boolean): Promise<Response> {
  const settings = await loadSettings(env);
  const allow = Array.isArray(settings["redactAllow"]) ? (settings["redactAllow"] as string[]) : [];

  switch (action) {
    case "allow":
      if (req.method === "GET") return json({ allow });
      if (!isAdmin) return json({ error: "only an admin token may change the allow list" }, 403);
      return writeAllow(req, env, allow);

    case "clear":
      if (!isAdmin) return json({ error: "only an admin token may clear the allow list" }, 403);
      await saveSettings(env.store, { ...settings, redactAllow: [] });
      return json({ allow: [] });

    case "import": {
      if (!isAdmin) return json({ error: "only an admin token may import an allow list" }, 403);
      const body = await readJson(req);
      if (!body.ok) return json({ error: body.message }, body.status);
      const input = body.value as { allow?: unknown; words?: unknown; text?: unknown };
      const words = wordsOf(input.allow ?? input.words ?? input.text);
      const next = [...new Set([...allow, ...words])].sort();
      await saveSettings(env.store, { ...settings, redactAllow: next });
      return json({ allow: next, imported: words.length });
    }

    case "rules": {
      const rules = ruleWords(settings);
      if (req.method === "GET") return json({ rules });
      if (!isAdmin) return json({ error: "only an admin token may change the rules" }, 403);
      const body = await readJson(req);
      if (!body.ok) return json({ error: body.message }, body.status);
      const input = body.value as { rules?: unknown; remove?: unknown };
      if (input.rules === undefined && input.remove === undefined) return json({ error: "send { rules: [words] }" }, 400);
      let next = [...rules];
      if (input.rules !== undefined) next = [...new Set(wordsOf(input.rules))];
      if (Array.isArray(input.remove)) {
        const drop = new Set(wordsOf(input.remove));
        next = next.filter((word) => !drop.has(word));
      }
      next.sort();
      await saveSettings(env.store, { ...settings, redactRules: next });
      return json({ rules: next });
    }

    case "route": {
      // The providers whose requests go out unmasked: a local model, say.
      const routes = Array.isArray(settings["redactRoutes"]) ? (settings["redactRoutes"] as string[]) : [];
      if (req.method === "GET") return json({ routes });
      if (!isAdmin) return json({ error: "only an admin token may change the routes" }, 403);
      const body = await readJson(req);
      if (!body.ok) return json({ error: body.message }, body.status);
      const input = body.value as { routes?: unknown };
      const next = [...new Set(wordsOf(input.routes))].sort();
      await saveSettings(env.store, { ...settings, redactRoutes: next });
      return json({ routes: next });
    }

    case "preview": {
      const body = await readJson(req);
      if (!body.ok) return json({ error: body.message }, body.status);
      const text = String((body.value as Record<string, unknown>).text ?? "");
      // Masking is the `redact` switch: with it off a request goes as it came,
      // and the preview says so rather than showing what would have been hidden.
      if (settings["maskSecrets"] !== true) return json({ text, masked: 0, found: [], allow, off: true });
      const masks = new Map<string, string>();
      const masked = maskText(text, masks, allowWords(settings), ruleWords(settings));
      return json({
        text: masked,
        // The values are never returned: a preview shows where a mask lands,
        // not what it hid.
        masked: [...masks.keys()].length,
        found: [...masks.keys()].map((placeholder) => ({ placeholder, kind: kindOf(placeholder) })),
        allow,
      });
    }

    case "summary":
      // What was masked in a window: this deployment keeps the rules, not a
      // history of the values it replaced.
      return json({ words: allow.length, masked: 0, sent: 0, days: [], rules: ruleWords(settings).length });

    case "records":
      return json({ records: [], limit: 0 });

    // The page's own record of one request: this deployment keeps rules, not
    // the bodies it replaced, so a record is an empty one and the page draws
    // its "nothing kept here" state instead of an error.
    case "record": {
      const key = new URL(req.url).searchParams.get("key") ?? "";
      return json({ key, at: 0, model: "", route: "", values: [], kept: false });
    }
    case "values":
      return json({ values: {} });
    case "value":
      // One masked value, by its placeholder: nothing is kept to hand back.
      return json({ value: "", kept: false });
    case "sent":
      return json({ body: "", kept: false });

    default:
      return json(
        { error: `${action}: the masking page's model files and its rules editor belong to a magpie running on a machine, so this deployment does not serve them` },
        501,
      );
  }
}

async function writeAllow(req: Request, env: Env, allow: string[]): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as { allow?: unknown; words?: unknown; text?: unknown; remove?: unknown };
  const given = input.allow ?? input.words ?? input.text ?? input.remove;
  if (given === undefined) {
    // A body with no field this route knows must not read as "clear it".
    return json({ error: "send { allow: [words] }, or { remove: [words] }" }, 400);
  }
  let next = [...allow];
  const add = wordsOf(input.allow ?? input.words ?? input.text);
  if (add.length > 0) next = [...new Set([...next, ...add])];
  if (Array.isArray(input.remove)) {
    const drop = new Set(wordsOf(input.remove));
    next = next.filter((word) => !drop.has(word));
  } else if (input.allow !== undefined && add.length === 0) {
    // An explicit empty `allow` is the page clearing the list; anything else
    // that carried no words changes nothing.
    next = [];
  }
  next.sort();
  const settings = await loadSettings(env);
  await saveSettings(env.store, { ...settings, redactAllow: next });
  return json({ allow: next });
}

function wordsOf(value: unknown): string[] {
  if (typeof value === "string") return value.split(/[\n,]/).map((word) => word.trim()).filter((word) => word.length > 0);
  if (Array.isArray(value)) return value.filter((word): word is string => typeof word === "string" && word.trim().length > 0).map((word) => word.trim());
  return [];
}

function kindOf(placeholder: string): string {
  return placeholder;
}
