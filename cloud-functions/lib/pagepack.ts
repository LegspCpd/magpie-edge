/**
 * The marketplace's page plugins this deployment draws itself.
 *
 * A page plugin is normally a package with an HTML file; twenty-two of the
 * registry's pages have no published package at all, so there is nothing to
 * serve. What each of them *does* is a view over this deployment's own data —
 * usage by day, by agent, by provider, a price table, the models served, the
 * MCP tools, a model bench, a chat — and that is what is written here: one page
 * per plugin, drawn in the window's own frame, reading the same
 * `/api/plugin-pages/read` a published page reads.
 *
 * The shell below is the whole of a page: a title, a tab row where it has one,
 * a body, and a script that asks for its reads and draws them. The keeper of
 * the reads is `lib/pluginhost.ts`.
 */

export interface PackPage {
  title: string;
  titles: Record<string, string>;
  reads: string[];
  /** The drawing this page uses; its first read's when it names none. */
  draw?: string;
}

/** The pages this deployment draws: keyed by the marketplace's package. */
export const PACK_PAGES: Record<string, PackPage> = {
  "@magpie-community/page-contributors": {
    title: "Contributors",
    titles: { zh: "贡献者墙" },
    reads: ["contributors"],
  },
  "@magpie-community/page-skill-usage": {
    title: "Skill usage",
    titles: { zh: "技能使用" },
    reads: ["skills:list"],
  },
  "@magpie-community/page-amp-usage": {
    title: "Amp usage",
    titles: { zh: "Amp 用量" },
    reads: ["usage:summary", "agents:list"],
  },
  "@magpie-community/page-day-card": {
    title: "Day card",
    titles: { zh: "今日小票" },
    reads: ["usage:day", "usage:summary"],
  },
  "@magpie-community/page-coding-daily": {
    title: "Coding daily",
    titles: { zh: "每日编码" },
    reads: ["ledger:days", "agents:list"],
  },
  "@magpie-community/page-fingerprint": {
    title: "Fingerprint",
    titles: { zh: "模型指纹" },
    reads: ["catalog:models"],
  },
  "@magpie-community/page-feishu-sidebar": {
    title: "Feishu sidebar",
    titles: { zh: "飞书侧栏" },
    reads: ["settings:read"],
    draw: "feishu",
  },
  "@magpie-community/page-chat": {
    title: "Chat",
    titles: { zh: "对话" },
    reads: ["catalog:models", "chat:send"],
  },
  "@magpie-community/page-agent-office": {
    title: "Agent office",
    titles: { zh: "Agent 办公室" },
    reads: ["agents:list"],
  },
  "@magpie-community/page-usage-tree": {
    title: "Account usage",
    titles: { zh: "账号用量" },
    reads: ["usage:summary", "catalog:models"],
  },
  "@magpie-community/page-agent-console": {
    title: "Agent console",
    titles: { zh: "Agent 控制台" },
    reads: ["agents:list", "ledger:days"],
  },
  "@magpie-community/page-window-warmup": {
    title: "Window warmup",
    titles: { zh: "窗口预热" },
    reads: ["warmup"],
  },
  "@magpie-community/page-free-tokens": {
    title: "Free tokens",
    titles: { zh: "Token 羊毛" },
    reads: ["catalog:models"],
  },
  "@magpie-community/page-model-pricing": {
    title: "Model pricing",
    titles: { zh: "模型费用" },
    reads: ["catalog:models"],
  },
  "@magpie-community/page-usage-board": {
    title: "Usage board",
    titles: { zh: "用量看板" },
    reads: ["ledger:days", "usage:summary"],
  },
  "@magpie-community/page-model-quota": {
    title: "Model quota",
    titles: { zh: "模型配额" },
    reads: ["keys:quota"],
  },
  "@magpie-community/page-pelican-bench": {
    title: "Bench",
    titles: { zh: "测试场" },
    reads: ["catalog:models", "chat:send"],
  },
  "@magpie-community/page-harnessweight": {
    title: "Harness weight",
    titles: { zh: "宿主权重" },
    reads: ["agents:list"],
  },
  "@magpie-community/page-ua-switcher": {
    title: "UA switcher",
    titles: { zh: "UA 切换" },
    reads: ["settings:read", "settings:write"],
    draw: "ua",
  },
  "@magpie-community/page-account-map": {
    title: "Billing",
    titles: { zh: "计费" },
    reads: ["usage:summary", "catalog:models"],
  },
  "@magpie-community/page-tools": {
    title: "MCP tools",
    titles: { zh: "MCP 工具" },
    reads: ["tools:list"],
  },
  "@magpie-community/page-fleet": {
    title: "Fleet",
    titles: { zh: "舰队" },
    reads: ["catalog:models", "keys:quota"],
  },
};

/** The page a package is drawn as, or nothing when this deployment draws none. */
export function packPageOf(pkg: string): PackPage | undefined {
  return PACK_PAGES[pkg];
}

const esc = (value: string): string => value.replace(/[&<>"]/g, (hit) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[hit]!);

/**
 * One page, as the frame loads it: the shell, and the script that asks for the
 * reads it declared and draws them.
 */
export function packPageHtml(pkg: string, locale = "en"): string {
  const page = PACK_PAGES[pkg];
  if (!page) return "<!doctype html><p>no such page</p>";
  const title = page.titles[locale] ?? page.titles[locale.split("-")[0] ?? ""] ?? page.title;
  return `<!doctype html>
<html lang="${esc(locale)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<script src="_magpie/bridge.js"></script>
<style>
:root{--bg:var(--magpie-bg,#fff);--card:var(--magpie-card,#f6f6f7);--pane:var(--magpie-pane,var(--card));--fg:var(--magpie-fg,#1d1d1f);--muted:var(--magpie-muted,#6e6e73);--line:var(--magpie-line,#e5e5ea);--accent:var(--magpie-accent,#4f46e5);--accent-soft:var(--magpie-accent-soft,rgba(79,70,229,.14));--red:var(--magpie-red,#d70015);--green:var(--magpie-green,#128a3f)}
*{box-sizing:border-box}
html,body{margin:0;background:var(--bg);color:var(--fg)}
body{padding:20px 24px 32px;font:13px/1.45 var(--magpie-font,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif)}
h1{font-size:20px;font-weight:600;margin:0 0 4px;letter-spacing:-.01em}
h2{font-size:13px;font-weight:600;margin:22px 0 8px}
.sub{color:var(--muted);margin:0 0 16px;min-height:1.4em}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-bottom:8px}
@media(max-width:640px){.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
.tile{background:var(--pane);border:1px solid var(--line);border-radius:10px;padding:10px 12px;min-width:0}
.tile .k{color:var(--muted);font-size:12px}
.tile .v{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tile .s{color:var(--muted);font-size:12px}
table{width:100%;border-collapse:collapse}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);font-size:12px;vertical-align:top}
th{color:var(--muted);font-weight:600}
td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar{height:4px;border-radius:2px;background:var(--accent-soft);overflow:hidden;margin-top:4px}
.bar i{display:block;height:100%;background:var(--accent)}
.empty,.error{color:var(--muted);margin:12px 0}
.error{color:var(--red)}
input,textarea,button{font:inherit;color:inherit}
textarea,input[type=text]{width:100%;background:var(--pane);border:1px solid var(--line);border-radius:8px;padding:8px}
button{background:var(--accent);color:var(--magpie-accent-fg,#fff);border:0;border-radius:8px;padding:6px 12px;cursor:pointer}
button.ghost{background:var(--pane);color:var(--fg);border:1px solid var(--line)}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.chat{display:grid;gap:8px;margin-top:12px}
.msg{background:var(--pane);border:1px solid var(--line);border-radius:10px;padding:8px 10px;white-space:pre-wrap}
.msg.me{border-color:transparent;background:var(--accent-soft)}
code{font-family:var(--magpie-code,ui-monospace,Menlo,monospace);font-size:12px}
</style>
</head>
<body>
<h1>${esc(title)}</h1>
<p class="sub" id="sub"></p>
<div id="app" data-kind="${esc(page.draw ?? page.reads[0] ?? "")}" data-page="${esc(pkg)}" data-reads='${esc(JSON.stringify(page.reads))}'></div>
<script src="app.js"></script>
</body>
</html>`;
}

/**
 * The script every one of these pages runs: it asks for its reads through the
 * window (the only part holding a session) and draws what the package it stands
 * for shows.
 */
export const PACK_PAGE_JS = `(() => {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const num = (n) => Number(n || 0).toLocaleString();
  const money = (n) => "$" + (Number(n || 0) < 1 ? Number(n || 0).toFixed(4) : Number(n || 0).toFixed(2));
  const esc = (t) => String(t == null ? "" : t);

  function tiles(box, list) {
    const grid = el("div", "tiles");
    for (const t of list) {
      const tile = el("div", "tile");
      tile.append(el("div", "k", t.k), el("div", "v", t.v));
      if (t.s) tile.append(el("div", "s", t.s));
      grid.append(tile);
    }
    box.append(grid);
  }

  function table(box, head, rows) {
    if (!rows || rows.length === 0) { box.append(el("p", "empty", "nothing to show yet")); return; }
    const t = el("table");
    const hr = el("tr");
    for (const h of head) hr.append(el("th", "", h));
    const thead = el("thead");
    thead.append(hr);
    const body = el("tbody");
    for (const row of (rows || [])) {
      const tr = el("tr");
      (row || []).forEach((cell, at) => {
        const numeric = typeof cell === "number" || (typeof cell === "string" && /^[$0-9][0-9.,$% ]*$/.test(cell) && /(calls|token|cost|used|limit|ms|price|share)/i.test(String(head[at] || "")));
        const td = el("td", numeric ? "num" : "", typeof cell === "number" ? num(cell) : esc(cell));
        tr.append(td);
      });
      body.append(tr);
    }
    t.append(thead, body);
    box.append(t);
  }

  function bars(box, rows) {
    if (!rows || rows.length === 0) { box.append(el("p", "empty", "nothing to show yet")); return; }
    const most = Math.max(1, ...rows.map((r) => r.value));
    for (const row of rows) {
      const line = el("div");
      const head = el("div", "row");
      head.append(el("span", "", row.name), el("span", "sub", row.detail || ""));
      head.style.justifyContent = "space-between";
      const bar = el("div", "bar");
      const fill = el("i");
      fill.style.width = Math.max(2, Math.round((row.value / most) * 100)) + "%";
      bar.append(fill);
      line.append(head, bar);
      line.style.marginBottom = "10px";
      box.append(line);
    }
  }

  const fail = (err) => { const p = el("p", "error", String(err && err.message ? err.message : err)); $("app").append(p); };

  const draw = {
    contributors(box, [wall]) {
      $("sub").textContent = "the marketplace's plugins, by the package that carries them";
      const byScope = new Map();
      for (const entry of wall.packages || []) {
        const scope = entry.package.startsWith("@") ? entry.package.split("/")[0] : "independent";
        byScope.set(scope, [...(byScope.get(scope) || []), entry.name || entry.package]);
      }
      tiles(box, [{ k: "packages", v: num(wall.packages.length) }, { k: "namespaces", v: num(byScope.size) }, { k: "kinds", v: num(new Set((wall.packages || []).map((entry) => entry.kind)).size) }]);
      box.append(el("h2", "", "namespaces"));
      table(box, ["namespace", "plugins"], [...byScope].map(([scope, names]) => [scope, names.slice(0, 6).join(", ") + (names.length > 6 ? "…" : "")]));
    },
    "skills:list"(box, [skills]) {
      $("sub").textContent = "the Library's skills, as this deployment knows them";
      tiles(box, [{ k: "skills", v: num(skills.skills.length) }]);
      table(box, ["skill", "description"], (skills.skills || []).map((skill) => [skill.name, (skill.description || "").slice(0, 160)]));
    },
    "usage:summary"(box, [summary, agents]) {
      $("sub").textContent = summary.since ? "since " + new Date(summary.since).toLocaleString() : "no calls yet";
      tiles(box, [
        { k: "calls", v: num(summary.calls) },
        { k: "errors", v: num(summary.errors) },
        { k: "tokens", v: num(summary.input + summary.output), s: num(summary.input) + " in · " + num(summary.output) + " out" },
        { k: "cost", v: money(summary.cost) },
      ]);
      if (agents && agents.agents) {
        box.append(el("h2", "", "agents"));
        bars(box, (agents.agents || []).map((agent) => ({ name: agent.agent || "(none)", value: agent.input + agent.output, detail: num(agent.calls) + " calls" })));
      }
      box.append(el("h2", "", "models"));
      table(box, ["model", "calls", "tokens", "cost"], (summary.models || []).map((model) => [model.model, model.calls, model.input + model.output, money(model.cost)]));
    },
    "usage:day"(box, [day, summary]) {
      $("sub").textContent = day.date;
      tiles(box, [
        { k: "calls", v: num(day.calls) },
        { k: "errors", v: num(day.errors) },
        { k: "tokens", v: num(day.input + day.output) },
        { k: "cost", v: money(day.cost) },
      ]);
      const average = (summary.models || []).length ? summary.cost / Math.max(1, (summary.models || []).length) : 0;
      box.append(el("h2", "", "today against the period"));
      table(box, ["measure", "today", "period"], [
        ["calls", day.calls, summary.calls],
        ["tokens", day.input + day.output, summary.input + summary.output],
        ["cost", money(day.cost), money(summary.cost)],
      ]);
      if (average) box.append(el("p", "sub", "an average model in this period cost " + money(average)));
      box.append(el("h2", "", "agents"));
      table(box, ["agent", "calls", "tokens"], (day.agents || []).map((agent) => [agent.agent || "(none)", agent.calls, agent.input + agent.output]));
    },
    "ledger:days"(box, [days, agents]) {
      $("sub").textContent = "the last days the ledger holds";
      bars(box, (days.days || []).slice(-14).map((one) => ({ name: one.date, value: one.calls, detail: num(one.calls) + " calls" })));
      if (agents && agents.agents) {
        box.append(el("h2", "", "agents"));
        table(box, ["agent", "calls", "tokens", "last"], (agents.agents || []).map((agent) => [agent.agent || "(none)", agent.calls, agent.input + agent.output, agent.last ? new Date(agent.last).toLocaleString() : ""]));
      }
    },
    "agents:list"(box, [agents]) {
      $("sub").textContent = "every agent this gateway has answered";
      tiles(box, [{ k: "agents", v: num(agents.agents.length) }, { k: "calls", v: num((agents.agents || []).reduce((sum, a) => sum + a.calls, 0)) }]);
      table(box, ["agent", "calls", "tokens", "last model"], (agents.agents || []).map((agent) => [agent.agent || "(none)", agent.calls, agent.input + agent.output, agent.lastModel || ""]));
    },
    "catalog:models"(box, [catalog]) {
      $("sub").textContent = "what this deployment serves";
      const rows = [];
      for (const provider of catalog.providers) for (const model of provider.models) rows.push([provider.id + "/" + model.id, provider.api, money(model.price ? model.price.input : 0), money(model.price ? model.price.output : 0)]);
      tiles(box, [{ k: "providers", v: catalog.providers.length }, { k: "models", v: rows.length }]);
      table(box, ["model", "api", "price in", "price out"], rows);
    },
    "settings:read"(box, [settings]) {
      $("sub").textContent = "the operator's own knobs";
      const label = el("p", "sub", "user agent sent upstream");
      const input = el("input");
      input.type = "text";
      input.value = settings.userAgent || "";
      const save = el("button", "", "Save");
      save.onclick = async () => {
        try { await magpie.read("settings:write", { userAgent: input.value }); $("sub").textContent = "saved"; }
        catch (e) { fail(e); }
      };
      const row = el("div", "row");
      row.append(input, save);
      box.append(label, row);
    },
    ua(box, [settings]) {
      $("sub").textContent = "the user agent this gateway sends to the vendors";
      const presets = [
        ["Chrome on Windows", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"],
        ["Chrome on macOS", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"],
        ["curl", "curl/8.7.1"],
        ["magpie-edge", "magpie-edge"],
      ];
      tiles(box, [{ k: "in use", v: settings.userAgent || "magpie-edge" }]);
      const list = el("div");
      for (const [name, value] of presets) {
        const row = el("div", "row");
        row.style.marginBottom = "8px";
        const b = el("button", "ghost", name);
        b.onclick = async () => {
          try { await magpie.read("settings:write", { userAgent: value }); $("sub").textContent = name + " is in use"; }
          catch (e) { fail(e); }
        };
        row.append(b, el("code", "", value.slice(0, 60)));
        list.append(row);
      }
      box.append(list);
    },
    feishu(box, [settings]) {
      $("sub").textContent = "open the team's Feishu beside this window";
      const label = el("p", "sub", "the document this sidebar opens");
      const input = el("input");
      input.type = "text";
      input.value = settings.feishu || "https://www.feishu.cn";
      const open = el("button", "", "Open");
      open.onclick = () => window.open(input.value, "_blank");
      const row = el("div", "row");
      row.append(input, open);
      box.append(label, row);
      box.append(el("p", "sub", "a frame in this window cannot reach Feishu itself, so the document opens as a tab of its own"));
    },
    "keys:quota"(box, [quota]) {
      $("sub").textContent = "the gateway keys and the limits they carry";
      tiles(box, [{ k: "keys", v: num(quota.keys.length) }]);
      table(box, ["key", "agent", "used", "limit"], (quota.keys || []).map((key) => [key.name || key.id, key.agent || "", key.used, key.maxRequests || "—"]));
    },
    "tools:list"(box, [tools]) {
      $("sub").textContent = "the MCP server every agent connects to";
      tiles(box, [{ k: "tools", v: num(tools.tools.length) }]);
      table(box, ["tool", "what it does", "plugin"], (tools.tools || []).map((tool) => [tool.name, tool.description, tool.plugin || ""]));
    },
    warmup(box, [warm]) {
      $("sub").textContent = "each endpoint this deployment serves, and how it answered";
      tiles(box, [{ k: "endpoints", v: num(warm.endpoints.length) }, { k: "slowest", v: (Math.max(0, ...(warm.endpoints || []).map((one) => one.millis))) + " ms" }]);
      table(box, ["endpoint", "status", "ms"], (warm.endpoints || []).map((one) => [one.path, one.status, one.millis]));
    },
    chat(box, [catalog]) {
      $("sub").textContent = "talk to a model this deployment serves, through the window's own session";
      const models = [];
      for (const provider of catalog.providers) for (const model of provider.models) models.push(provider.id + "/" + model.id);
      const pick = el("select");
      for (const id of models) { const o = el("option", "", id); o.value = id; pick.append(o); }
      pick.style.cssText = "background:var(--pane);border:1px solid var(--line);border-radius:8px;padding:6px";
      const log = el("div", "chat");
      const input = el("textarea");
      input.rows = 3;
      input.placeholder = "ask something";
      const send = el("button", "", "Send");
      const history = [];
      send.onclick = async () => {
        const text = input.value.trim();
        if (!text) return;
        history.push({ role: "user", content: text });
        log.append(el("div", "msg me", text));
        input.value = "";
        const pending = el("div", "msg", "…");
        log.append(pending);
        try {
          const answer = await magpie.read("chat:send", { model: pick.value, messages: history });
          pending.textContent = answer.text || "(no text)";
          history.push({ role: "assistant", content: answer.text || "" });
        } catch (e) { pending.textContent = String(e.message || e); pending.className = "msg error"; }
      };
      const row = el("div", "row");
      row.append(pick, send);
      box.append(row, input, log);
    },
  };

  (async () => {
    await magpie.ready;
    const kind = $("app").dataset.kind || "";
    const reads = JSON.parse($("app").dataset.reads || "[]");
    const drawIt = draw[kind];
    if (!drawIt) { $("sub").textContent = "this page has nothing to draw"; return; }
    try {
      const answers = [];
      for (const read of reads) answers.push(read.endsWith(":write") || read.endsWith(":send") ? null : await magpie.read(read, {}));
      drawIt($("app"), answers);
    } catch (e) { fail(e); }
  })();
})();
`;
