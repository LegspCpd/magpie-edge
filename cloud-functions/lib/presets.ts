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
  /** What a serverless deployment cannot do with it, said plainly. */
  note?: string;
}

export const PRESETS: readonly Preset[] = [
  {
    id: "openai",
    name: "OpenAI",
    base: { chat: "https://api.openai.com/v1", responses: "https://api.openai.com/v1" },
    api: "responses",
    auth: "bearer",
    models: ["gpt-5.2", "gpt-5.2-mini", "gpt-5.1", "o4-mini"],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    base: { anthropic: "https://api.anthropic.com/v1" },
    api: "anthropic",
    auth: "x-api-key",
    models: ["claude-opus-4-9", "claude-sonnet-4-9", "claude-haiku-4-5"],
  },
  {
    id: "gemini",
    name: "Google Gemini",
    base: { gemini: "https://generativelanguage.googleapis.com/v1beta" },
    api: "gemini",
    auth: "x-goog-api-key",
    models: ["gemini-3-pro", "gemini-3-flash", "gemini-2.5-pro"],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    base: { chat: "https://api.deepseek.com/v1" },
    api: "chat",
    auth: "bearer",
    models: ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-chat"],
  },
  {
    id: "moonshot",
    name: "Moonshot (Kimi)",
    base: { chat: "https://api.moonshot.cn/v1" },
    api: "chat",
    auth: "bearer",
    models: ["kimi-k2.5", "kimi-k2-turbo"],
  },
  {
    id: "zhipu",
    name: "Zhipu (GLM)",
    base: { chat: "https://open.bigmodel.cn/api/paas/v4" },
    api: "chat",
    auth: "bearer",
    models: ["glm-5.3", "glm-5", "glm-4.7"],
  },
  {
    id: "dashscope",
    name: "Alibaba Bailian (Qwen)",
    base: { chat: "https://dashscope.aliyuncs.com/compatible-mode/v1" },
    api: "chat",
    auth: "bearer",
    models: ["qwen3.5-max", "qwen3.5-plus", "qwen3-coder-plus"],
  },
  {
    id: "ark",
    name: "Volcengine Ark",
    base: { chat: "https://ark.cn-beijing.volces.com/api/v3" },
    api: "chat",
    auth: "bearer",
    models: ["doubao-seed-2.0-pro", "doubao-seed-1.8"],
  },
  {
    id: "minimax",
    name: "MiniMax",
    base: { chat: "https://api.minimax.io/v1" },
    api: "chat",
    auth: "bearer",
    models: ["minimax-m3", "minimax-m2.5"],
  },
  {
    id: "stepfun",
    name: "StepFun",
    base: { chat: "https://api.stepfun.com/v1" },
    api: "chat",
    auth: "bearer",
    models: ["step-3", "step-2-16k"],
  },
  {
    id: "hunyuan",
    name: "Tencent Hunyuan",
    base: { chat: "https://api.hunyuan.cloud.tencent.com/v1" },
    api: "chat",
    auth: "bearer",
    models: ["hunyuan-t1", "hunyuan-turbos"],
  },
  {
    id: "siliconflow",
    name: "SiliconFlow",
    base: { chat: "https://api.siliconflow.cn/v1" },
    api: "chat",
    auth: "bearer",
    models: ["deepseek-ai/DeepSeek-V4", "Qwen/Qwen3.5-235B"],
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    base: { chat: "https://openrouter.ai/api/v1" },
    api: "chat",
    auth: "bearer",
    models: ["anthropic/claude-sonnet-4.9", "openai/gpt-5.2", "google/gemini-3-pro"],
  },
  {
    id: "groq",
    name: "Groq",
    base: { chat: "https://api.groq.com/openai/v1" },
    api: "chat",
    auth: "bearer",
    models: ["llama-4.1-70b", "kimi-k2-instruct"],
  },
  {
    id: "mistral",
    name: "Mistral",
    base: { chat: "https://api.mistral.ai/v1" },
    api: "chat",
    auth: "bearer",
    models: ["mistral-large-latest", "codestral-latest"],
  },
  {
    id: "xai",
    name: "xAI (Grok)",
    base: { chat: "https://api.x.ai/v1", responses: "https://api.x.ai/v1" },
    api: "chat",
    auth: "bearer",
    models: ["grok-5", "grok-4-fast"],
  },
  {
    id: "together",
    name: "Together AI",
    base: { chat: "https://api.together.xyz/v1" },
    api: "chat",
    auth: "bearer",
    models: ["deepseek-ai/DeepSeek-V4", "Qwen/Qwen3.5-235B"],
  },
  {
    id: "fireworks",
    name: "Fireworks AI",
    base: { chat: "https://api.fireworks.ai/inference/v1" },
    api: "chat",
    auth: "bearer",
    models: ["accounts/fireworks/models/deepseek-v4", "accounts/fireworks/models/qwen3p5-235b"],
  },
  {
    id: "custom",
    name: "Custom (OpenAI-compatible)",
    base: { chat: "" },
    api: "chat",
    auth: "bearer",
    models: [],
  },
];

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
