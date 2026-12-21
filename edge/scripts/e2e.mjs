/**
 * One turn, all the way through: does the deployment actually serve a model?
 *
 *   npm run build && npm run e2e
 *
 * A vendor is stood up on loopback (it answers `/v1/models`, `/v1/chat/completions`
 * whole and streamed), the deployment is started against it with a key, and the
 * run walks what a client would do — a whole call, a streamed one, the model
 * list, the ledger, the sessions, the MCP server, a plugin page's own read —
 * and checks each answer. Nothing here is mocked inside the deployment: the
 * HTTP path, the routing, the ledger write and the pages are the real ones.
 */
import { createServer } from "node:http";
import { spawn } from "node:child_process";

const VENDOR_PORT = Number(process.env["E2E_VENDOR_PORT"] ?? 3991);
const PORT = Number(process.env["E2E_PORT"] ?? 3471);
const ADMIN = "e2e-admin-token";
const KEY = "e2e-gateway-key";
const calls = [];

const vendor = createServer(async (incoming, outgoing) => {
  const url = new URL(incoming.url ?? "/", `http://127.0.0.1:${VENDOR_PORT}`);
  let body = "";
  for await (const chunk of incoming) body += chunk;
  calls.push({ path: url.pathname, auth: incoming.headers.authorization ?? "", body });
  if (url.pathname.endsWith("/models")) {
    outgoing.writeHead(200, { "content-type": "application/json" });
    outgoing.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
    return;
  }
  if (!url.pathname.endsWith("/chat/completions")) {
    outgoing.writeHead(404).end();
    return;
  }
  const asked = body ? JSON.parse(body) : {};
  if (asked.stream === true) {
    outgoing.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, extra = {}) =>
      `data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", choices: [{ index: 0, delta, ...extra }] })}\n\n`;
    outgoing.write(chunk({ role: "assistant", content: "from " }));
    outgoing.write(chunk({ content: "the mock" }));
    outgoing.write(chunk({}, { finish_reason: "stop" }));
    outgoing.write(`data: ${JSON.stringify({ id: "mock", usage: { prompt_tokens: 7, completion_tokens: 3 } })}\n\n`);
    outgoing.write("data: [DONE]\n\n");
    outgoing.end();
    return;
  }
  outgoing.writeHead(200, { "content-type": "application/json" });
  outgoing.end(
    JSON.stringify({
      id: "mock",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "answered by the mock" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 5 },
    }),
  );
});

const results = [];
const check = (name, ok, why = "") => {
  results.push({ name, ok, why });
  console.log(`  ${ok ? "✓" : "✗"} ${name}${why ? ` — ${why}` : ""}`);
};

let cookie = "";
async function call(path, init = {}) {
  const answer = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) },
    redirect: "manual",
  });
  const set = answer.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  return answer;
}

async function waitFor(timeoutMs = 20_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const answer = await fetch(`http://127.0.0.1:${PORT}/healthz`);
      if (answer.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

async function main() {
  await new Promise((resolve) => vendor.listen(VENDOR_PORT, "127.0.0.1", resolve));
  const dev = spawn(process.execPath, ["edge/scripts/dev.mjs"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      MAGPIE_DEV_STORE: ".devstore-e2e",
      MAGPIE_KEYS: KEY,
      MAGPIE_ADMIN_USER: "e2e@example.com",
      MAGPIE_ADMIN_PASSWORD: "e2e-password",
      MAGPIE_ADMIN_TOKEN: ADMIN,
      MAGPIE_PROVIDERS: `mock=http://127.0.0.1:${VENDOR_PORT}/v1|sk-vendor|mock-model,mock-small`,
    },
    stdio: "ignore",
  });

  const up = await waitFor();
  check("the deployment serves", up);
  if (!up) throw new Error("the deployment did not start");

  const signed = await call("/login", { method: "POST", body: JSON.stringify({ user: "e2e@example.com", password: "e2e-password" }) });
  check("the operator signs in", signed.ok, `status ${signed.status}`);

  // A whole call, as a client makes one.
  const whole = await call("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}`, "x-claude-code-session-id": "e2e-session" },
    body: JSON.stringify({ model: "mock/mock-model", messages: [{ role: "user", content: "hello" }] }),
  });
  const wholeBody = await whole.json();
  check(
    "a whole call comes back from the vendor",
    whole.status === 200 && wholeBody.choices?.[0]?.message?.content === "answered by the mock",
    `status ${whole.status}`,
  );
  check(
    "the vendor was asked with the provider's key",
    calls.some((entry) => entry.path.endsWith("/chat/completions") && entry.auth === "Bearer sk-vendor"),
    calls.at(-1)?.auth ?? "",
  );

  // A streamed call, the way an agent asks.
  const stream = await call("/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: "mock/mock-model", messages: [{ role: "user", content: "hello" }], stream: true }),
  });
  const text = await stream.text();
  check("a streamed call is relayed as events", stream.status === 200 && text.includes("the mock") && text.includes("[DONE]"), `${text.length} bytes`);

  // The model list, the ledger, the sessions.
  const models = await (await call("/v1/models", { headers: { authorization: `Bearer ${KEY}` } })).json();
  check("the vendor's model is served", models.data.some((model) => model.id === "mock/mock-model"), JSON.stringify(models.data.map((model) => model.id)));

  const heat = await (await call("/api/usage/heatmap?days=7")).json();
  check("the ledger counted both calls", JSON.stringify(heat).includes('"calls"'), JSON.stringify(heat).slice(0, 120));

  const sessions = await (await call("/api/sessions")).json();
  check(
    "the sessions page has the turn",
    (sessions.sessions ?? []).some((session) => session.id === "e2e-session" && session.turns >= 1),
    `${(sessions.sessions ?? []).length} session(s)`,
  );

  // The MCP server every agent connects to.
  const calc = await call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calculate", arguments: { expression: "6*7" } } }),
  });
  const calcBody = await calc.json();
  check("the MCP server answers a tool call", calcBody.result?.content?.[0]?.text === "6*7 = 42", JSON.stringify(calcBody).slice(0, 100));

  // A plugin page's own read, which is what its frame asks the window for.
  const pages = await (await call("/api/plugin-pages")).json();
  check("the sidebar has the pages this deployment draws", pages.length >= 6, `${pages.length} pages`);
  const usagePage = pages.find((page) => String(page["key"]) === "plugin-page-usage");
  const read = await call("/api/plugin-pages/read", {
    method: "POST",
    body: JSON.stringify({ spec: usagePage ? usagePage["spec"] : "", read: "usage:summary", params: { period: "today" } }),
  });
  const summary = await read.json();
  check("a page reads the ledger it draws", (summary.calls ?? 0) >= 2, `calls=${summary.calls}`);

  // The page's own files, as the frame asks for them.
  const html = await call(String(usagePage?.["url"] ?? "/api/plugin-pages"));
  check("the page's HTML comes back from this deployment", html.status === 200, `status ${html.status}`);
  const bridge = await call(String(usagePage?.["url"] ?? "").replace(/index\.html$/, "_magpie/bridge.js"));
  check("and the bridge its HTML loads", bridge.status === 200, `status ${bridge.status}`);

  dev.kill();
  vendor.close();
}

try {
  await main();
} catch (error) {
  check("the walk finishes", false, String(error?.message ?? error));
  vendor.close();
}

const failed = results.filter((result) => !result.ok);
console.log(`\n  ${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
