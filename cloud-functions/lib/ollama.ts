/**
 * The Ollama API, for a client that takes a custom endpoint only as an Ollama
 * server (Zed's Ollama provider, and anything else that speaks it).
 *
 * magpie serves `/api/tags`, `/api/version`, `/api/show` and its chat routes
 * from the gateway itself (`internal/gateway/ollama.go`). Here they are a thin
 * translation onto the same pipeline every other client uses: an Ollama chat is
 * a Chat Completion, and its answer is read back into Ollama's shape.
 */
import { json, readJson } from "./http.js";
import type { Caller } from "./gateway.js";
import type { Catalog, handleCompletion } from "./gateway.js";
import type { Env } from "./types.js";

const VERSION = "0.6.0-magpie";

interface OllamaMessage {
  role?: string;
  content?: string;
}

export function ollamaVersion(): Response {
  return json({ version: VERSION });
}

/** `/api/tags`: every model, named `provider/model` as the rest of magpie names them. */
export function ollamaTags(catalog: Catalog): Response {
  const models: Record<string, unknown>[] = [];
  const now = new Date().toISOString();
  for (const provider of catalog.providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      models.push({
        name: `${provider.id}/${model.id}`,
        model: `${provider.id}/${model.id}`,
        modified_at: now,
        size: 0,
        digest: `${provider.id}-${model.id}`,
        details: {
          parent_model: "",
          format: "api",
          family: provider.id,
          families: [provider.id],
          parameter_size: "",
          quantization_level: "",
        },
      });
    }
  }
  return json({ models });
}

/** `/api/show`: what a model is, in Ollama's shape. */
export function ollamaShow(catalog: Catalog, name: string): Response {
  const slash = name.indexOf("/");
  const providerID = slash > 0 ? name.slice(0, slash) : "";
  const provider = catalog.providers.find((entry) => entry.id === providerID);
  const model = slash > 0 ? name.slice(slash + 1) : name;
  if (!provider || !provider.models.some((entry) => entry.id === model)) {
    return json({ error: `no model ${name}` }, 404);
  }
  return json({
    details: { parent_model: "", format: "api", family: provider.id, families: [provider.id], parameter_size: "", quantization_level: "" },
    model_info: { "magpie.provider": provider.id, "magpie.model": model, "magpie.api": provider.api },
    capabilities: ["completion", "tools"],
  });
}

/**
 * `/api/chat` and `/api/generate`: one turn, answered in Ollama's shape.
 *
 * The answer is asked for whole and then written as one chunk and a `done`
 * line (or as the single object a non-streaming client reads): the gateway's
 * own stream is not re-shaped here, and a client waiting on tokens waits for
 * the whole answer.
 */
export async function ollamaChat(
  req: Request,
  env: Env,
  catalog: Catalog,
  caller: Caller,
  complete: typeof handleCompletion,
  generate: boolean,
): Promise<Response> {
  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const model = typeof input.model === "string" ? input.model : "";
  if (!model) return json({ error: "the request names no model" }, 400);

  const messages: Record<string, unknown>[] = [];
  if (generate) {
    const prompt = typeof input.prompt === "string" ? input.prompt : "";
    const system = typeof input.system === "string" ? input.system : "";
    if (system) messages.push({ role: "system", content: system });
    messages.push({ role: "user", content: prompt });
  } else {
    for (const entry of Array.isArray(input.messages) ? input.messages : []) {
      const message = entry as OllamaMessage;
      if (typeof message.content !== "string") continue;
      messages.push({ role: message.role === "assistant" ? "assistant" : message.role === "system" ? "system" : "user", content: message.content });
    }
  }

  const chat = {
    model,
    messages,
    stream: false,
    ...(input.options && typeof input.options === "object" ? {} : {}),
  };
  const forwarded = new Request(req.url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: req.headers.get("authorization") ?? "" },
    body: JSON.stringify(chat),
  });
  const answer = await complete(forwarded, env, "chat", catalog, caller);
  if (!answer.ok) {
    const text = await answer.text().catch(() => "");
    return json({ error: messageOf(text) ?? `the gateway answered ${answer.status}` }, answer.status);
  }
  const reply = (await answer.json().catch(() => ({}))) as Record<string, unknown>;
  const choice = (Array.isArray(reply.choices) ? (reply.choices[0] as Record<string, unknown>) : {}) ?? {};
  const message = (choice.message ?? {}) as Record<string, unknown>;
  const content = typeof message.content === "string" ? message.content : "";
  const usage = (reply.usage ?? {}) as Record<string, unknown>;
  const created = new Date().toISOString();
  const evalCount = Number(usage.completion_tokens ?? 0);
  const promptCount = Number(usage.prompt_tokens ?? 0);

  const result: Record<string, unknown> = {
    model,
    created_at: created,
    done: true,
    done_reason: "stop",
    ...(generate ? { response: content } : { message: { role: "assistant", content } }),
    prompt_eval_count: promptCount,
    eval_count: evalCount,
  };
  if (input.stream !== true) return json(result);

  // A streaming client reads newline-delimited JSON: one piece, then done.
  const first: Record<string, unknown> = { ...result, done: false };
  delete first["done_reason"];
  const lines = `${JSON.stringify(generate ? { ...first, response: content } : first)}\n${JSON.stringify(result)}\n`;
  return new Response(lines, { status: 200, headers: { "content-type": "application/x-ndjson", "cache-control": "no-store" } });
}

function messageOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    const error = parsed.error as Record<string, unknown> | string | undefined;
    if (typeof error === "string") return error;
    if (error && typeof error === "object" && typeof error.message === "string") return error.message;
  } catch {
    // Not JSON: the words themselves are the message.
  }
  return text.slice(0, 300) || undefined;
}
