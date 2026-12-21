/**
 * The vendors magpie knows by name, so adding one is a key and nothing else.
 *
 * The Go gateway keeps the same list in `internal/catalog` and
 * `internal/provider/presets.go`; here it is data, because the serverless
 * gateway has no per-vendor code paths beyond a base URL and an auth style.
 */
import type { AuthStyle, Protocol, Provider } from "./types.js";

export interface Preset {
  id: string;
  name: string;
  base: Partial<Record<Protocol, string>>;
  api: Protocol;
  auth: AuthStyle;
  /** Models offered when the user adds the preset without listing any. */
  models: string[];
  /** True for a server that needs no key (a local model). */
  keyless?: boolean;
  /** What the sheet says under the name: a plan's note, or what a vendor asks for. */
  note?: string;
  /** The asset the sheet draws beside the name. */
  icon?: string;
  /** `vendor`, `relay` or `local`: the heading it is listed under. */
  kind?: string;
}

/** One entry of the catalogue the original ships (`internal/provider/presets.go`). */
interface CatalogueEntry {
  id: string;
  name: string;
  short: string;
  icon: string;
  kind: string;
  chat: string;
  responses: string;
  anthropic: string;
  models: string[];
  note: string;
  noKey: boolean;
  sponsored: boolean;
  endpoint: string;
  endpointNeeded: string;
  website: string;
  keysUrl: string;
}

/**
 * Every vendor and relay the original knows, as the Add sheet groups them:
 * the makers' own APIs, the relays that resell them, and the two servers that
 * run on this machine. The list is the original's own table, so a vendor the
 * desktop app offers is offered here with the same name, icon and address.
 */
import catalogue from "./presets.json";

/**
 * The endpoints this deployment used before the catalogue arrived, kept where
 * they differ: a vendor sold as two regions (Kimi's China one, Alibaba's,
 * Volcengine's) starts at the endpoint its own users have, and the editor
 * offers the other as a choice.
 */
const BASES: Record<string, Record<string, string>> = {
  "openai": {
    "chat": "https://api.openai.com/v1",
    "responses": "https://api.openai.com/v1"
  },
  "anthropic": {
    "anthropic": "https://api.anthropic.com/v1"
  },
  "gemini": {
    "gemini": "https://generativelanguage.googleapis.com/v1beta"
  },
  "deepseek": {
    "chat": "https://api.deepseek.com/v1"
  },
  "moonshot": {
    "chat": "https://api.moonshot.cn/v1"
  },
  "zhipu": {
    "chat": "https://open.bigmodel.cn/api/paas/v4"
  },
  "dashscope": {
    "chat": "https://dashscope.aliyuncs.com/compatible-mode/v1"
  },
  "ark": {
    "chat": "https://ark.cn-beijing.volces.com/api/v3"
  },
  "minimax": {
    "chat": "https://api.minimax.io/v1"
  },
  "stepfun": {
    "chat": "https://api.stepfun.com/v1"
  },
  "hunyuan": {
    "chat": "https://api.hunyuan.cloud.tencent.com/v1"
  },
  "siliconflow": {
    "chat": "https://api.siliconflow.cn/v1"
  },
  "openrouter": {
    "chat": "https://openrouter.ai/api/v1"
  },
  "groq": {
    "chat": "https://api.groq.com/openai/v1"
  },
  "mistral": {
    "chat": "https://api.mistral.ai/v1"
  },
  "xai": {
    "chat": "https://api.x.ai/v1",
    "responses": "https://api.x.ai/v1"
  },
  "together": {
    "chat": "https://api.together.xyz/v1"
  },
  "fireworks": {
    "chat": "https://api.fireworks.ai/inference/v1"
  }
};

/**
 * The models a preset offers when the Add sheet is used without listing any,
 * and the wire protocol its vendor answers best. The catalogue's own `models`
 * belong to plans that name them; these are the vendor's well-known ones.
 */
const KNOWN: Record<string, { models: string[]; api?: Protocol; auth?: AuthStyle }> = {
  "openai": {
    "models": [
      "gpt-5.2",
      "gpt-5.2-mini",
      "gpt-5.1",
      "o4-mini"
    ],
    "api": "responses",
    "auth": "bearer"
  },
  "anthropic": {
    "models": [
      "claude-opus-4-9",
      "claude-sonnet-4-9",
      "claude-haiku-4-5"
    ],
    "api": "anthropic",
    "auth": "x-api-key"
  },
  "gemini": {
    "models": [
      "gemini-3-pro",
      "gemini-3-flash",
      "gemini-2.5-pro"
    ],
    "api": "gemini",
    "auth": "x-goog-api-key"
  },
  "deepseek": {
    "models": [
      "deepseek-v4-pro",
      "deepseek-v4-flash",
      "deepseek-chat"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "moonshot": {
    "models": [
      "kimi-k2.5",
      "kimi-k2-turbo"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "zhipu": {
    "models": [
      "glm-5.3",
      "glm-5",
      "glm-4.7"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "dashscope": {
    "models": [
      "qwen3.5-max",
      "qwen3.5-plus",
      "qwen3-coder-plus"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "ark": {
    "models": [
      "doubao-seed-2.0-pro",
      "doubao-seed-1.8"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "minimax": {
    "models": [
      "minimax-m3",
      "minimax-m2.5"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "stepfun": {
    "models": [
      "step-3",
      "step-2-16k"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "hunyuan": {
    "models": [
      "hunyuan-t1",
      "hunyuan-turbos"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "siliconflow": {
    "models": [
      "deepseek-ai/DeepSeek-V4",
      "Qwen/Qwen3.5-235B"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "openrouter": {
    "models": [
      "anthropic/claude-sonnet-4.9",
      "openai/gpt-5.2",
      "google/gemini-3-pro"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "groq": {
    "models": [
      "llama-4.1-70b",
      "kimi-k2-instruct"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "mistral": {
    "models": [
      "mistral-large-latest",
      "codestral-latest"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "xai": {
    "models": [
      "grok-5",
      "grok-4-fast"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "together": {
    "models": [
      "deepseek-ai/DeepSeek-V4",
      "Qwen/Qwen3.5-235B"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "fireworks": {
    "models": [
      "accounts/fireworks/models/deepseek-v4",
      "accounts/fireworks/models/qwen3p5-235b"
    ],
    "api": "chat",
    "auth": "bearer"
  },
  "custom": {
    "models": [],
    "api": "chat",
    "auth": "bearer"
  }
};

function protocolOf(entry: CatalogueEntry): Protocol {
  if (entry.responses) return "responses";
  if (entry.chat) return "chat";
  if (entry.anthropic) return "anthropic";
  return "chat";
}

export const PRESETS: readonly Preset[] = (catalogue as unknown as CatalogueEntry[]).map((entry) => {
  const known = KNOWN[entry.id];
  const api = known?.api ?? protocolOf(entry);
  const base: Partial<Record<Protocol, string>> = {};
  if (entry.chat) base.chat = entry.chat;
  if (entry.responses) base.responses = entry.responses;
  for (const [protocol, url] of Object.entries(BASES[entry.id] ?? {})) base[protocol as Protocol] = url;
  // An Anthropic endpoint is a root: the client asks `<root>/v1/messages`.
  if (entry.anthropic) base.anthropic = entry.anthropic.replace(/\/+$/, "").endsWith("/v1") ? entry.anthropic : entry.anthropic.replace(/\/+$/, "") + "/v1";
  return {
    id: entry.id,
    name: entry.name,
    base,
    api,
    auth: known?.auth ?? (api === "anthropic" ? "x-api-key" : "bearer"),
    models: entry.models.length > 0 ? entry.models : (known?.models ?? []),
    keyless: entry.noKey === true,
    icon: entry.icon,
    kind: entry.kind,
    note: entry.note || entry.endpointNeeded || "",
  };
});

export function presetByID(id: string): Preset | undefined {
  const wanted = id.trim().toLowerCase();
  return PRESETS.find((preset) => preset.id === wanted);
}

/** A provider from a preset, the way `magpie provider add <preset> <key>` makes one. */
export function providerFromPreset(preset: Preset, key: string, base?: string): Provider {
  const bases: Provider["base"] = { ...preset.base };
  if (base) bases[preset.api] = base.replace(/\/+$/, "");
  return {
    id: preset.id,
    name: preset.name,
    base: bases,
    api: preset.api,
    key: preset.keyless ? undefined : key,
    auth: preset.auth,
    models: preset.models.map((id) => ({ id })),
    enabled: true,
  };
}
