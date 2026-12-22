/**
 * OpenAI Chat Completions, both directions.
 *
 * Requests come from agents that speak OpenAI's chat API (Codex on a chat
 * provider, Cursor, most SDKs); replies go back to them, or to another
 * protocol's client through the representation in `ir.ts`.
 */
import type { IrContentPart, IrFinish, IrMessage, IrPart, IrRequest, IrResponse, IrStreamEvent, IrToolCall, IrToolChoice, IrUsage } from "./ir.js";
import { imageFromUrl, normaliseParameters } from "./ir.js";

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function contentParts(content: unknown): IrContentPart[] {
  if (typeof content === "string") return content.length > 0 ? [{ type: "text", text: content }] : [];
  const parts: IrContentPart[] = [];
  for (const raw of asArray(content)) {
    const part = asObject(raw);
    const type = str(part.type);
    if (type === "text" || type === "input_text" || type === "output_text") {
      const text = str(part.text);
      if (text) parts.push({ type: "text", text });
    } else if (type === "image_url") {
      const url = str(asObject(part.image_url).url) ?? str(part.image_url);
      const image = url ? imageFromUrl(url) : undefined;
      if (image) parts.push(image);
    }
  }
  return parts;
}

export function parseChatRequest(body: unknown): IrRequest {
  const b = asObject(body);
  const system: string[] = [];
  const messages: IrMessage[] = [];

  for (const raw of asArray(b.messages)) {
    const m = asObject(raw);
    const role = str(m.role) ?? "user";
    if (role === "system" || role === "developer") {
      const text = contentParts(m.content).map((p) => (p.type === "text" ? p.text : "")).join("");
      if (text) system.push(text);
      continue;
    }
    if (role === "tool" || role === "function") {
      const result: IrPart = {
        type: "tool_result",
        toolCallId: str(m.tool_call_id) ?? str(m.name) ?? "",
        parts: contentParts(m.content),
      };
      pushInto(messages, "user", result);
      continue;
    }
    const parts: IrPart[] = contentParts(m.content);
    for (const call of asArray(m.tool_calls)) {
      const c = asObject(call);
      const fn = asObject(c.function);
      parts.push({
        type: "tool_call",
        id: str(c.id) ?? `call_${parts.length}`,
        name: str(fn.name) ?? "",
        arguments: str(fn.arguments) ?? "{}",
      });
    }
    const reasoning = str(m.reasoning_content) ?? str(m.reasoning);
    if (reasoning) parts.unshift({ type: "reasoning", text: reasoning });
    if (parts.length === 0) continue;
    pushInto(messages, role === "assistant" ? "assistant" : "user", ...parts);
  }

  const tools = asArray(b.tools)
    .map((raw) => asObject(raw))
    .filter((t) => str(t.type) === "function" || t.function !== undefined)
    .map((t) => {
      const fn = asObject(t.function);
      return { name: str(fn.name) ?? "", description: str(fn.description), parameters: normaliseParameters(fn.parameters) };
    })
    .filter((t) => t.name !== "");

  const rawChoice = b.tool_choice;
  let toolChoice: IrToolChoice | undefined;
  if (typeof rawChoice === "string") {
    if (rawChoice === "auto" || rawChoice === "none" || rawChoice === "required") toolChoice = { mode: rawChoice };
  } else if (rawChoice && typeof rawChoice === "object") {
    const name = str(asObject(asObject(rawChoice).function).name);
    if (name) toolChoice = { mode: "tool", name };
  }

  return {
    model: str(b.model) ?? "",
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: num(b.max_completion_tokens) ?? num(b.max_tokens),
    temperature: num(b.temperature),
    topP: num(b.top_p),
    stop: typeof b.stop === "string" ? [b.stop] : asArray(b.stop).map((s) => str(s)).filter((s): s is string => !!s),
    stream: b.stream === true,
    reasoningEffort: str(b.reasoning_effort),
  };
}

function pushInto(messages: IrMessage[], role: "user" | "assistant", ...parts: IrPart[]): void {
  const last = messages[messages.length - 1];
  if (last && last.role === role) {
    last.parts.push(...parts);
    return;
  }
  messages.push({ role, parts });
}

export function buildChatRequest(ir: IrRequest, model: string): Json {
  const messages: Json[] = [];
  if (ir.system.length > 0) messages.push({ role: "system", content: ir.system.join("\n\n") });

  for (const message of ir.messages) {
    const text = message.parts
      .map((p) => (p.type === "text" ? p.text : p.type === "reasoning" ? "" : ""))
      .filter((s) => s.length > 0);
    const images = message.parts.filter((p): p is Extract<IrPart, { type: "image" }> => p.type === "image");
    const calls = message.parts.filter((p): p is IrToolCall => p.type === "tool_call");
    const results = message.parts.filter((p): p is Extract<IrPart, { type: "tool_result" }> => p.type === "tool_result");

    const shown: Json[] = [];
    for (const result of results) {
      const body = result.parts.map((p) => (p.type === "text" ? p.text : "")).filter((text) => text.length > 0).join("\n");
      messages.push({ role: "tool", tool_call_id: result.toolCallId, content: body });
      for (const part of result.parts) {
        if (part.type !== "image") continue;
        const url = part.data ? `data:${part.mediaType};base64,${part.data}` : part.url;
        if (url) shown.push({ type: "image_url", image_url: { url } });
      }
    }
    if (shown.length > 0) {
      messages.push({ role: "user", content: [{ type: "text", text: "The tool returned an image:" }, ...shown] });
    }

    if (text.length === 0 && images.length === 0 && calls.length === 0) continue;

    let content: unknown = text.join("\n\n");
    if (images.length > 0) {
      const parts: Json[] = text.map((t) => ({ type: "text", text: t }));
      for (const image of images) {
        const url = image.data ? `data:${image.mediaType};base64,${image.data}` : image.url;
        if (url) parts.push({ type: "image_url", image_url: { url } });
      }
      content = parts;
    }
    const out: Json = { role: message.role, content };
    if (calls.length > 0) {
      out.tool_calls = calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      }));
      if (text.length === 0) out.content = null;
    }
    messages.push(out);
  }

  const body: Json = { model, messages, stream: ir.stream };
  if (ir.tools.length > 0) {
    body.tools = ir.tools.map((tool) => ({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    }));
    const choice = ir.toolChoice;
    if (choice) {
      body.tool_choice =
        choice.mode === "tool" ? { type: "function", function: { name: choice.name } } : choice.mode;
    }
  }
  if (ir.maxTokens !== undefined) body.max_tokens = ir.maxTokens;
  if (ir.temperature !== undefined) body.temperature = ir.temperature;
  if (ir.topP !== undefined) body.top_p = ir.topP;
  if (ir.stop.length > 0) body.stop = ir.stop;
  if (ir.reasoningEffort) body.reasoning_effort = ir.reasoningEffort;
  if (ir.stream) body.stream_options = { include_usage: true };
  return body;
}

export function parseChatResponse(body: unknown): IrResponse {
  const b = asObject(body);
  const choice = asObject(asArray(b.choices)[0]);
  const message = asObject(choice.message);
  const toolCalls: IrToolCall[] = asArray(message.tool_calls).map((raw, index) => {
    const c = asObject(raw);
    const fn = asObject(c.function);
    return { type: "tool_call", id: str(c.id) ?? `call_${index}`, name: str(fn.name) ?? "", arguments: str(fn.arguments) ?? "{}" };
  });
  const usage = asObject(b.usage);
  return {
    id: str(b.id) ?? "",
    model: str(b.model) ?? "",
    text: textOfParts(contentParts(message.content)),
    reasoning: str(message.reasoning_content) ?? str(message.reasoning) ?? "",
    toolCalls,
    finish: finishOf(str(choice.finish_reason), toolCalls.length > 0),
    rawFinish: str(choice.finish_reason),
    usage: usageOf(usage),
  };
}

export function buildChatResponse(ir: IrResponse, model: string): Json {
  const message: Json = { role: "assistant", content: ir.text.length > 0 ? ir.text : null };
  if (ir.reasoning) message.reasoning_content = ir.reasoning;
  if (ir.toolCalls.length > 0) {
    message.tool_calls = ir.toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: { name: call.name, arguments: call.arguments },
    }));
  }
  return {
    id: ir.id || `chatcmpl_${Date.now().toString(36)}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message, finish_reason: chatFinish(ir, ir.toolCalls.length > 0) }],
    usage: {
      prompt_tokens: ir.usage.input ?? 0,
      completion_tokens: ir.usage.output ?? 0,
      total_tokens: (ir.usage.input ?? 0) + (ir.usage.output ?? 0),
      prompt_tokens_details: { cached_tokens: ir.usage.cacheRead ?? 0 },
      completion_tokens_details: { reasoning_tokens: ir.usage.reasoning ?? 0 },
    },
  };
}

/** Reads Chat's own stream into the representation. */
export async function* readChatStream(events: AsyncIterable<{ data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  // A Chat stream may interleave two calls' argument deltas: index 0, index 1,
  // then index 0 again. Each index keeps its own state, and a call is closed
  // only where the stream stops naming it, never when another one speaks.
  const calls = new Map<number, { id: string; name: string }>();
  let started = false;
  let finish: string | undefined;
  for await (const event of events) {
    if (event.data === "[DONE]") break;
    let chunk: Json;
    try {
      chunk = asObject(JSON.parse(event.data));
    } catch {
      continue;
    }
    if (!started) {
      started = true;
      yield { type: "start", id: str(chunk.id), model };
    }
    if (chunk.usage) yield { type: "usage", usage: usageOf(asObject(chunk.usage)) };
    for (const rawChoice of asArray(chunk.choices)) {
      const choice = asObject(rawChoice);
      const delta = asObject(choice.delta);
      const reasoning = str(delta.reasoning_content) ?? str(delta.reasoning);
      if (reasoning) yield { type: "reasoning", text: reasoning };
      const text = str(delta.content);
      if (text) yield { type: "text", text };
      for (const rawCall of asArray(delta.tool_calls)) {
        const call = asObject(rawCall);
        let index = num(call.index) ?? calls.size;
        const fn = asObject(call.function);
        // A relay that gives every call index 0 and a different id is naming
        // two calls, not one: the second takes an index of its own, or its
        // arguments would be glued to the first (upstream #9637).
        const named = str(call.id);
        if (named && calls.has(index) && calls.get(index)!.id !== named) {
          index = Math.max(...calls.keys()) + 1;
        }
        const known = calls.get(index);
        const id = str(call.id) ?? known?.id ?? `call_${index}`;
        const name = str(fn.name) ?? known?.name ?? "";
        if (!known) {
          calls.set(index, { id, name });
          yield { type: "tool_start", index, id, name };
        } else if (name && !known.name) {
          // A continuation that names the call it continues.
          known.name = name;
        }
        const args = str(fn.arguments);
        if (args) yield { type: "tool_args", index, delta: args };
      }
      const reason = str(choice.finish_reason);
      if (reason) finish = reason;
    }
  }
  for (const index of [...calls.keys()].sort((a, b) => a - b)) yield { type: "tool_end", index };
  if (finish) yield { type: "finish", finish: finishOf(finish, calls.size > 0), raw: finish };
}

/** Writes the representation as Chat's stream, the shape OpenAI SDKs parse. */
export async function* writeChatStream(events: AsyncIterable<IrStreamEvent>, model: string, id: string): AsyncGenerator<Uint8Array> {
  const created = Math.floor(Date.now() / 1000);
  const chunk = (delta: Json, finishReason: string | null = null, usage?: Json): string =>
    `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {}),
    })}\n\n`;

  yield new TextEncoder().encode(chunk({ role: "assistant", content: "" }));
  const open = new Map<number, boolean>();
  for await (const event of events) {
    switch (event.type) {
      case "text":
        yield new TextEncoder().encode(chunk({ content: event.text }));
        break;
      case "reasoning":
        yield new TextEncoder().encode(chunk({ reasoning_content: event.text }));
        break;
      case "tool_start":
        open.set(event.index, true);
        yield new TextEncoder().encode(
          chunk({ tool_calls: [{ index: event.index, id: event.id, type: "function", function: { name: event.name, arguments: "" } }] }),
        );
        break;
      case "tool_args":
        yield new TextEncoder().encode(
          chunk({ tool_calls: [{ index: event.index, function: { arguments: event.delta } }] }),
        );
        break;
      case "tool_end":
        open.delete(event.index);
        break;
      case "usage":
        yield new TextEncoder().encode(
          chunk({}, null, {
            prompt_tokens: event.usage.input ?? 0,
            completion_tokens: event.usage.output ?? 0,
            total_tokens: (event.usage.input ?? 0) + (event.usage.output ?? 0),
            prompt_tokens_details: { cached_tokens: event.usage.cacheRead ?? 0 },
            completion_tokens_details: { reasoning_tokens: event.usage.reasoning ?? 0 },
          }),
        );
        break;
      case "finish":
        yield new TextEncoder().encode(chunk({}, event.finish === "tool_calls" ? "tool_calls" : event.finish === "length" ? "length" : event.finish === "content_filter" ? "content_filter" : "stop"));
        break;
      case "error":
        yield new TextEncoder().encode(`data: ${JSON.stringify({ error: { message: event.message, type: "upstream_error" } })}\n\n`);
        break;
      case "ping":
        yield new TextEncoder().encode(": ping\n\n");
        break;
      case "async_openai_chunk":
        yield new TextEncoder().encode(`data: ${JSON.stringify(event.chunk)}\n\n`);
        break;
      default:
        break;
    }
  }
  yield new TextEncoder().encode("data: [DONE]\n\n");
}

function usageOf(usage: Json): IrUsage {
  const promptDetails = asObject(usage.prompt_tokens_details);
  const completionDetails = asObject(usage.completion_tokens_details);
  return {
    input: num(usage.prompt_tokens) ?? num(usage.input_tokens),
    output: num(usage.completion_tokens) ?? num(usage.output_tokens),
    cacheRead: num(promptDetails.cached_tokens) ?? num(usage.cache_read_input_tokens),
    cacheWrite: num(usage.cache_creation_input_tokens),
    reasoning: num(completionDetails.reasoning_tokens),
  };
}

function textOfParts(parts: IrContentPart[]): string {
  return parts.map((p) => (p.type === "text" ? p.text : "")).join("");
}

function finishOf(raw: string | undefined, hadTools: boolean): IrFinish {
  const word = (raw ?? "").toLowerCase();
  if (word === "stop" || word === "") return hadTools ? "stop" : "stop";
  if (word === "length") return "length";
  if (word === "tool_calls" || word === "function_call") return "tool_calls";
  if (word === "content_filter") return "content_filter";
  return "other";
}

function chatFinish(ir: IrResponse, hadTools: boolean): string {
  if (ir.finish === "tool_calls" || hadTools) return "tool_calls";
  if (ir.finish === "length") return "length";
  if (ir.finish === "content_filter") return "content_filter";
  return "stop";
}
