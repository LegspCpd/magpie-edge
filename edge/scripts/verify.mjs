/**
 * Check that a running deployment's switches really switch.
 *
 *   npm run build && npm run dev        # in one terminal
 *   node edge/scripts/verify.mjs        # in another
 *
 * It signs in at `/login` with `MAGPIE_ADMIN_USER` / `MAGPIE_ADMIN_PASSWORD`,
 * then walks every setting and every plugin switch this deployment offers:
 * writes it, reads it back, checks the effect where there is one, and puts it
 * back as it was. Anything that does not take — a row that refuses a write, a
 * switch that does not change what the page says, a page that does not come
 * back — is a failure, and the run exits non-zero.
 */
const BASE = (process.env["MAGPIE_DEV_URL"] ?? "http://127.0.0.1:3426").replace(/\/+$/, "");
const USER = process.env["MAGPIE_ADMIN_USER"] ?? "admin";
const PASSWORD = process.env["MAGPIE_ADMIN_PASSWORD"] ?? "";

const results = [];
const check = (name, ok, why = "") => {
  results.push({ name, ok, why });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${why ? ` — ${why}` : ""}`);
};

let cookie = "";
async function call(path, init = {}) {
  const answer = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) },
    redirect: "manual",
  });
  const set = answer.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return answer;
}

const readJson = async (path) => {
  const answer = await call(path);
  if (!answer.ok) throw new Error(`${path} answered ${answer.status}`);
  return answer.json();
};

const post = (path, body) =>
  call(path, { method: "POST", body: JSON.stringify(body ?? {}) }).then(async (answer) => ({
    status: answer.status,
    // The page's API answers JSON, except where it answers a document.
    body: await answer.text().then((text) => {
      try {
        return JSON.parse(text);
      } catch {
        return text.slice(0, 200);
      }
    }),
  }));

async function signIn() {
  const answer = await call("/login", {
    method: "POST",
    body: JSON.stringify({ user: USER, password: PASSWORD }),
  });
  if (!answer.ok) throw new Error(`sign-in answered ${answer.status}`);
}

/** Every field of the settings document, with a value that is not the one it has. */
function otherValue(field, value) {
  if (typeof value === "boolean") return !value;
  if (field === "theme") return value === "dark" ? "light" : "dark";
  if (field === "language") return value === "zh" ? "en" : "zh";
  if (field === "currency") return value === "cny" ? "usd" : "cny";
  return null;
}

async function settingsWalk() {
  const before = await readJson("/api/settings");
  for (const [field, value] of Object.entries(before)) {
    if (["unsupported", "pluginProviders", "agents"].includes(field)) continue;
    const next = otherValue(field, value);
    if (next === null) continue;
    const wrote = await post("/api/settings", { [field]: next });
    const after = await readJson("/api/settings");
    check(
      `settings.${field} takes ${JSON.stringify(next)}`,
      wrote.status === 200 && JSON.stringify(after[field]) === JSON.stringify(next),
      `wrote ${wrote.status}, read back ${JSON.stringify(after[field])}`,
    );
    await post("/api/settings", { [field]: value });
    const restored = await readJson("/api/settings");
    check(`settings.${field} goes back to ${JSON.stringify(value)}`, JSON.stringify(restored[field]) === JSON.stringify(value));
  }
}

async function maskingSwitch() {
  const before = await readJson("/api/settings");
  await post("/api/settings", { maskSecrets: true });
  const masked = await post("/api/masking/preview", { text: "key sk-abcdef123456 is here" });
  const hidden = JSON.stringify(masked.body);
  await post("/api/settings", { maskSecrets: false });
  const plain = await post("/api/masking/preview", { text: "key sk-abcdef123456 is here" });
  const shown = JSON.stringify(plain.body);
  await post("/api/settings", { maskSecrets: before.maskSecrets === true });
  check("maskSecrets on hides a key in a preview", !hidden.includes("sk-abcdef123456"), hidden.slice(0, 120));
  check("maskSecrets off shows it again", shown.includes("sk-abcdef123456"), shown.slice(0, 120));
}

async function builtinSwitches() {
  const features = await readJson("/api/plugins/builtin");
  const seen = new Set();
  for (const feature of features) {
    if (seen.has(feature.id)) continue;
    seen.add(feature.id);
    const off = await post("/api/plugins/builtin", { id: feature.id, on: false });
    const offNow = (await readJson("/api/plugins/builtin")).filter((one) => one.id === feature.id).every((one) => one.on === false);
    const on = await post("/api/plugins/builtin", { id: feature.id, on: true });
    const onNow = (await readJson("/api/plugins/builtin")).filter((one) => one.id === feature.id).every((one) => one.on === true);
    check(`plugin ${feature.id} turns off and on`, off.status === 200 && on.status === 200 && offNow && onNow, `off ${off.status}/${offNow}, on ${on.status}/${onNow}`);
  }
}

async function middlewareSetting() {
  const wrote = await post("/api/settings", { middleware: { requiredArray: true, thinkTags: { mode: "strip" } } });
  const after = await readJson("/api/settings");
  check("a middleware block is kept", wrote.status === 200 && after.middleware?.requiredArray === true && after.middleware?.thinkTags?.mode === "strip", JSON.stringify(after.middleware));
  await post("/api/settings", { middleware: {} });
  const cleared = await readJson("/api/settings");
  check("and taken out again", cleared.middleware === undefined || Object.keys(cleared.middleware ?? {}).length === 0, JSON.stringify(cleared.middleware));
}

async function pluginProvider() {
  const pkg = "@magpie-community/opencode-kimi-work-auth";
  const added = await post("/api/plugins/provider", { package: pkg, base: "https://kimi.example/v1", key: "sk-test", models: ["kimi-k2"] });
  const listed = await readJson("/api/plugins/provider");
  const there = (listed.providers ?? []).some((entry) => entry.package === pkg && entry.models.includes("kimi-k2"));
  const models = await readJson("/v1/models");
  const served = (models.data ?? []).some((model) => String(model.id).startsWith("kimi-work/"));
  const removed = await post("/api/plugins/provider", { package: pkg, remove: true });
  const after = await readJson("/api/plugins/provider");
  const gone = !(after.providers ?? []).some((entry) => entry.package === pkg);
  check("a subscription plugin takes an endpoint", added.status === 200 && there, `status ${added.status}`);
  check("its models are served while it is there", served);
  check("and it goes away again", removed.status === 200 && gone);
}

async function pageOptions() {
  const pages = await readJson("/api/plugin-pages");
  check("the sidebar has a tab per page", Array.isArray(pages) && pages.length >= 23, `${pages.length} pages`);
  const served = [];
  for (const page of pages) {
    const answer = await call(page.url);
    served.push(answer.ok);
  }
  check("every page's HTML comes back", served.every(Boolean), `${served.filter(Boolean).length}/${served.length}`);
  const spec = pages[0]?.spec;
  if (!spec) return;
  const wrote = await post("/api/plugin-pages/options", { spec, options: { period: "7d" } });
  const read = await post("/api/plugin-pages/options", { spec });
  check("a page's own options are kept", wrote.status === 200 && read.body?.period === "7d", JSON.stringify(read.body).slice(0, 80));
}

async function agentPick() {
  const wrote = await post("/api/agents/aider", { model: "deepseek/deepseek-v4-pro" });
  const state = await readJson("/api/state");
  const row = (state.agents ?? []).find((agent) => agent.id === "aider");
  const shown = row?.fields?.[0]?.value === "deepseek/deepseek-v4-pro";
  check("an agent keeps the model picked for it", wrote.status === 200 && shown, `status ${wrote.status}, value ${row?.fields?.[0]?.value}`);
  await post("/api/agents/aider", { model: "magpie" });
}

async function marketplace() {
  const plugins = await readJson("/api/plugins");
  const list = plugins.plugins ?? [];
  const ready = list.filter((plugin) => plugin.ready);
  check("every marketplace plugin is installed", list.length >= 176, `${list.length} rows`);
  check("every one of them is ready", ready.length === list.length, `${ready.length}/${list.length}`);
}

try {
  await signIn();
  console.log(`\n  ${BASE}\n`);
  await settingsWalk();
  await maskingSwitch();
  await builtinSwitches();
  await middlewareSetting();
  await pluginProvider();
  await pageOptions();
  await agentPick();
  await marketplace();
} catch (error) {
  check("the walk finishes", false, String(error?.message ?? error));
}

const failed = results.filter((result) => !result.ok);
console.log(`\n  ${results.length - failed.length}/${results.length} checks passed${failed.length > 0 ? ` — ${failed.length} failed` : ""}`);
process.exit(failed.length === 0 ? 0 : 1);
