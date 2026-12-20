/**
 * Every vendor plugin the marketplace publishes, ported.
 *
 * The base URLs, header names and model ids are taken from each published
 * package (0.1–0.2 line, read from npm at the time of writing). What each
 * package does beyond that — driving the vendor's CLI, reading its config
 * directory, a browser callback — is what a function cannot do, so each one
 * says here what a user does instead: import the sign-in it produces.
 */
import type { VendorSpec } from "./contract.js";

const UA_FACTORY = "1.0.0";

export const VENDORS: readonly VendorSpec[] = [
  {
    id: "grok",
    name: "Grok (SuperGrok / X Premium+)",
    pkg: "@magpie-community/opencode-grok-auth",
    api: "chat",
    base: { chat: "https://cli-chat-proxy.grok.com/v1" },
    auth: "bearer",
    importKind: "token",
    importFrom: "the access token in ~/.grok/auth.json, or `grok login` then that file",
    models: ["grok-4.7", "grok-4.5", "grok-4-fast"],
    headers: () => ({
      // The Grok Build client's own identity: the proxy serves the CLI alone.
      "x-grok-client-identifier": "grok-shell",
      "x-grok-client-mode": "cli",
      "x-grok-client-version": "1.0.92",
    }),
  },
  {
    id: "cursor",
    name: "Cursor",
    pkg: "@magpie-community/opencode-cursor-auth",
    api: "chat",
    base: { chat: "https://api2.cursor.sh" },
    auth: "bearer",
    importKind: "token",
    importFrom: "Cursor's access token (cursor.com → dashboard), or the token in its local storage",
    models: ["claude-4.5-haiku", "claude-sonnet-5", "gpt-5.5", "gemini-3.5-flash"],
    headers: () => ({
      "x-cursor-client-version": "1.5.0",
      "x-cursor-client-type": "cli",
      "x-cursor-streaming": "true",
    }),
  },
  {
    id: "commandcode-plan",
    name: "Command Code",
    pkg: "@magpie-community/opencode-commandcode-auth",
    api: "chat",
    base: { chat: "https://api.commandcode.ai" },
    auth: "bearer",
    importKind: "apikey",
    importFrom: "an API key from commandcode.ai",
    models: ["claude-fable-5-1", "claude-opus-4-8", "claude-haiku-5-5"],
    headers: () => ({
      "x-command-code-version": "1.0.0",
      "x-cli-environment": "cli",
      "x-cli-surface": "cli",
    }),
  },
  {
    id: "devin",
    name: "Devin",
    pkg: "@magpie-community/opencode-devin-auth",
    api: "chat",
    base: { chat: "https://api.devin.ai" },
    auth: "bearer",
    importKind: "token",
    importFrom: "the token app.devin.ai → Settings → CLI issues",
    models: ["claude-5-fable", "claude-5-fable-high", "claude-fable-5-1"],
  },
  {
    id: "factory",
    name: "Factory",
    pkg: "@magpie-community/opencode-factory-auth",
    api: "anthropic",
    base: { anthropic: "https://api.factory.ai" },
    auth: "bearer",
    importKind: "token",
    importFrom: "Factory's CLI sign-in (it refreshes through WorkOS), or an API key",
    models: ["claude-fable-5.2", "claude-opus-4-8", "claude-haiku-5-5"],
    headers: (account) => ({
      "x-factory-client": "cli",
      "x-client-version": UA_FACTORY,
      ...(account.extra?.["org"] ? { "x-factory-org-id": account.extra["org"] } : {}),
    }),
  },
  {
    id: "kiro",
    name: "Kiro",
    pkg: "@magpie-community/opencode-kiro-auth",
    api: "chat",
    base: { chat: "https://runtime.us-east-1.kiro.dev" },
    auth: "bearer",
    importKind: "token",
    importFrom: "the token in ~/.kiro/kiro-auth-token.json (Kiro's CLI sign-in)",
    models: ["claude-sonnet-5", "claude-haiku-4-5", "claude-opus-5-5"],
    headers: () => ({
      "x-amzn-kiro-agent-mode": "cli",
      "x-amz-user-agent": "aws-sdk-js/3 kiro",
    }),
  },
  {
    id: "mimo-app",
    name: "Xiaomi MiMo",
    pkg: "@magpie-community/opencode-mimo-auth",
    api: "chat",
    base: { chat: "https://mimo-server-sgp.xiaomimimo.com/api" },
    auth: "bearer",
    importKind: "cookie",
    importFrom: "the Cookie header of a signed-in platform.xiaomimimo.com page",
    models: ["mimo-v2.6-pro", "mimo-v2.6-flash", "mimo-pro", "mimo-flash"],
    headers: () => ({ "x-client-version": "1.0.0", "x-mimo-source": "cli" }),
  },
  {
    id: "qoder",
    name: "Qoder",
    pkg: "@magpie-community/opencode-qoder-auth",
    api: "chat",
    base: { chat: "https://api3.qoder.sh" },
    auth: "bearer",
    importKind: "token",
    importFrom: "Qoder's CLI sign-in (~/.qoder), or an API key",
    models: ["qwen3.8-max-preview"],
    headers: () => ({ "x-model-key": "qoder" }),
  },
  {
    id: "qoder-cn",
    name: "Qoder CN",
    pkg: "@magpie-community/opencode-qoder-auth",
    api: "chat",
    base: { chat: "https://gateway.qoder.com.cn" },
    auth: "bearer",
    importKind: "token",
    importFrom: "Qoder CN's CLI sign-in (~/.qoder), or an API key",
    models: ["qwen3.8-max-preview"],
    headers: () => ({ "x-model-key": "qoder" }),
  },
  {
    id: "workbuddy",
    name: "WorkBuddy",
    pkg: "@magpie-community/opencode-workbuddy-auth",
    api: "chat",
    base: { chat: "https://www.workbuddy.ai" },
    auth: "bearer",
    importKind: "token",
    importFrom: "a key from workbuddy.ai/profile/keys, or the CLI's sign-in",
    models: ["deepseek-v4-pro", "glm-5.3", "gemini-3.5-flash", "deepseek-v4.1-flash"],
  },
  {
    id: "zcode",
    name: "ZCode",
    pkg: "@magpie-community/opencode-zcode-auth",
    api: "anthropic",
    base: { anthropic: "https://api.z.ai/api/anthropic" },
    auth: "bearer",
    importKind: "apikey",
    importFrom: "a key from z.ai (ZCode's Coding Plan)",
    models: ["glm-5.4", "glm-5.3-flash"],
  },
  {
    id: "zed",
    name: "Zed",
    pkg: "@magpie-community/opencode-zed-auth",
    api: "chat",
    base: { chat: "https://cloud.zed.dev" },
    auth: "bearer",
    importKind: "token",
    importFrom: "the token Zed's agent host uses (its own account), if your plan allows an API",
    models: ["claude-sonnet-5", "claude-opus-5-5", "gpt-5.5", "gemini-3.5-flash", "grok-4.7"],
    needsBase: false,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    pkg: "@magpie-community/opencode-antigravity-auth",
    api: "gemini",
    base: { gemini: "https://cloudcode-pa.googleapis.com/v1internal" },
    auth: "bearer",
    importKind: "token",
    importFrom: "the token the Antigravity CLI keeps after `agy` signs in",
    models: ["gemini-3-pro", "gemini-3-flash"],
    unavailable:
      "withdrawn for anyone new: Google bans accounts it sees on Code Assist through Antigravity's own client, and the package left the registry. An existing sign-in still works through the installed plugin on a machine; this deployment does not offer it to new users",
  },
];

export function vendorByID(id: string): VendorSpec | undefined {
  const wanted = id.trim().toLowerCase();
  return VENDORS.find((vendor) => vendor.id === wanted);
}

/** The vendors a deployment can serve today. */
export function servableVendors(): VendorSpec[] {
  return VENDORS.filter((vendor) => vendor.unavailable === undefined);
}
