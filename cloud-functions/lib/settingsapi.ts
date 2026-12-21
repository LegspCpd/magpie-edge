/**
 * `settings/<name>`: the Settings page's switches, one endpoint each.
 *
 * `internal/gui/assets/generalmore.js` and the settings scripts call
 * `api("settings/<name>", {field: value})` and take the answer as the whole
 * settings document (`prefs = state.settings = ns`), so every one of these
 * answers the flat document, merged.
 *
 * Two kinds of field live here:
 *
 * - one this deployment reads itself — the theme and language the page paints
 *   with, masking, the instance name, the request-text switch;
 * - one that only means something to a magpie on a machine (the panel's
 *   shortcut, autostart, the local network, TLS on this computer). Those are
 *   stored so the page agrees with itself, and named in `unsupported` so an
 *   operator reading settings.json can see they do nothing here.
 */
import { json, readJson } from "./http.js";
import { loadSettings, settingsForUI } from "./ui.js";
import { saveSettings } from "./settings.js";
import type { Env } from "./types.js";

/**
 * Fields a deployment honours. Anything outside this list is stored and
 * listed in `unsupported`: a page that draws a switch this deployment cannot
 * act on should not look like it changed something.
 */
const HONOURED = new Set([
  "theme",
  "lang",
  "language",
  "colorblind",
  "reduceMotion",
  "noBird",
  "noSavings",
  "noSavingsCard",
  "noSavingsPanel",
  "noGroupSavings",
  "noGroupTokens",
  "noNameLinks",
  "textSize",
  "currency",
  "maskSecrets",
  "redactRules",
  "redactAllow",
  "showRequestText",
  "gatewayConversations",
  "name",
  "instanceName",
  "hide",
  "prices",
  "searchApi",
  "searchKey",
  "searchKeys",
  "searchCount",
  "searchFetch",
  "searchQuota",
  "alertChannels",
]);

/**
 * The pref a named endpoint writes: `settings/plain-names` is `plainNames`.
 *
 * The window posts a named preference as the body it would give the field
 * (`{mode}`, `{on}`, `{value}`, or the field itself), so the value is looked
 * for in that order and kept under the field's own name — which is what the
 * page reads back when it draws the row again.
 */
const PREF_OF = (name: string): string => name.replace(/-([a-z0-9])/g, (_hit, letter: string) => letter.toUpperCase());

const suffixOf = (mode: string): Record<string, boolean> => {
  const clean = { plainNames: false, plainOwnNames: false, idNames: false, providerFirst: false };
  if (mode === "off") return { ...clean, plainNames: true };
  if (mode === "own") return { ...clean, plainOwnNames: true };
  if (mode === "id") return { ...clean, idNames: true };
  if (mode === "first") return { ...clean, providerFirst: true };
  return clean;
};

export async function settingsAction(name: string, req: Request, env: Env, isAdmin: boolean): Promise<Response> {
  if (req.method === "GET") {
    // A few of these are reads (the guide text, a search key's presence).
    return json(settingsForUI(await loadSettings(env)));
  }
  if (!isAdmin) return json({ error: "only an admin token may change settings" }, 403);
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);

  const patch = body.value && typeof body.value === "object" && !Array.isArray(body.value) ? { ...(body.value as Record<string, unknown>) } : {};
  // `settings/<name>` names the field it writes when the body does not.
  if (name && Object.keys(patch).length === 0) patch[name] = true;
  if (name) {
    const field = PREF_OF(name);
    const value = patch[field] ?? patch["mode"] ?? patch["value"] ?? patch["on"] ?? (Object.keys(patch).length === 1 ? Object.values(patch)[0] : undefined);
    if (value !== undefined && patch[field] === undefined) patch[field] = value;
    // The naming mode is four flags the page reads, not one word.
    if (name === "plain-names" && typeof value === "string") Object.assign(patch, suffixOf(value));
  }

  const current = await loadSettings(env);
  const next = { ...current, ...patch } as Record<string, unknown>;
  const unsupported = new Set<string>(Array.isArray(current["unsupported"]) ? (current["unsupported"] as string[]) : []);
  for (const field of Object.keys(patch)) {
    if (HONOURED.has(field)) unsupported.delete(field);
    else unsupported.add(field);
  }
  next["unsupported"] = [...unsupported].sort();
  await saveSettings(env.store, next as never);
  return json(settingsForUI(next as never));
}
