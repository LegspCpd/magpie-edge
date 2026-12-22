/**
 * Anthropic Messages, both directions.
 *
 * The side that matters most in practice is Claude Code: it speaks Messages
 * and magpie answers it on any provider, so `writeAnthropicStream` is what
 * a Claude Code turn sees when the model behind it is an OpenAI one.
 */
import type { IrContentPart, IrMessage, IrPart, IrRequest, IrResponse, IrStreamEvent, IrToolCall } from "./ir.js";
import { imageFromUrl, normaliseParameters } from "./ir.js";

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

export function parseAnthropicRequest(body: unknown): IrRequest {
  const b = asObject(body);
  const system: string[] = [];
  const rawSystem = b.system;
  if (typeof rawSystem === "string") {
    if (rawSystem) system.push(rawSystem);
  } else {
    for (const block of asArray(rawSystem)) {
      const text = str(asObject(block).text);
      if (text) system.push(text);
    }
  }

  const messages: IrMessage[] = [];
  for (const raw of asArray(b.messages)) {
    const m = asObject(raw);
    const role = str(m.role) === "assistant" ? "assistant" : "user";
    const parts: IrPart[] = [];
    const content = m.content;
    if (typeof content === "string") {
      if (content) parts.push({ type: "text", text: content });
    } else {
      for (const rawBlock of asArray(content)) {
        const block = asObject(rawBlock);
        switch (str(block.type)) {
          case "text": {
            const text = str(block.text);
            if (text) parts.push({ type: "text", text });
            break;
          }
          case "thinking": {
            const text = str(block.thinking);
            if (text) parts.push({ type: "reasoning", text, signature: str(block.signature) });
            break;
          }
          case "image": {
            const source = asObject(block.source);
            if (str(source.type) === "base64") {
              parts.push({ type: "image", mediaType: str(source.media_type) ?? "image/png", data: str(source.data) });
            } else if (str(source.type) === "url") {
              const url = str(source.url);
              const image = url ? imageFromUrl(url) : undefined;
              if (image) parts.push(image);
            }
            break;
          }
          case "tool_use":
            parts.push({
              type: "tool_call",
              id: str(block.id) ?? "",
              name: str(block.name) ?? "",
              arguments: JSON.stringify(block.input ?? {}),
            });
            break;
          case "tool_result": {
            const inner: IrContentPart[] = [];
            const resultContent = block.content;
            if (typeof resultContent === "string") inner.push({ type: "text", text: resultContent });
            else {
              for (const rawInner of asArray(resultContent)) {
                const part = asObject(rawInner);
                const text = str(part.text);
                if (text) inner.push({ type: "text", text });
                // A tool that hands back a picture or a file keeps it here,
                // where Anthropic allows one: a reader that dropped it made
                // the next turn a 400 (upstream #7476).
                if (str(part.type) === "image") {
                  const source = asObject(part.source);
                  if (str(source.type) === "base64") {
                    inner.push({ type: "image", mediaType: str(source.media_type) ?? "image/png", data: str(source.data) });
                  } else {
                    const url = str(source.url);
                    const image = url ? imageFromUrl(url) : undefined;
                    if (image) inner.push(image);
                  }
                }
                if (str(part.type) === "document") {
                  const source = asObject(part.source);
                  const name = str(part.title) ?? str(source.media_type) ?? "a file";
                  inner.push({ type: "text", text: `[the tool returned a file: ${name}]` });
                }
              }
            }
            parts.push({
              type: "tool_result",
              toolCallId: str(block.tool_use_id) ?? "",
              parts: inner,
              isError: block.is_error === true,
            });
            break;
          }
          default:
            break;
        }
      }
    }
    if (parts.length === 0) continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else messages.push({ role, parts });
  }

  const tools = asArray(b.tools)
    .map((raw) => asObject(raw))
    .map((tool) => ({
      name: str(tool.name) ?? "",
      description: str(tool.description),
      parameters: normaliseParameters(tool.input_schema),
    }))
    .filter((tool) => tool.name !== "");

  const rawChoice = asObject(b.tool_choice);
  const choiceType = str(rawChoice.type);
  let toolChoice: IrRequest["toolChoice"];
  if (choiceType === "auto") toolChoice = { mode: "auto" };
  else if (choiceType === "any") toolChoice = { mode: "required" };
  else if (choiceType === "none") toolChoice = { mode: "none" };
  else if (choiceType === "tool" && str(rawChoice.name)) toolChoice = { mode: "tool", name: str(rawChoice.name)! };

  const effort = str(asObject(b.thinking).type) === "enabled" ? "high" : undefined;

  return {
    model: str(b.model) ?? "",
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: num(b.max_tokens),
    temperature: num(b.temperature),
    topP: num(b.top_p),
    stop: asArray(b.stop_sequences).map((s) => str(s)).filter((s): s is string => !!s),
    stream: b.stream === true,
    reasoningEffort: effort,
  };
}

/**
 * A thinking block with no budget gets one.
 *
 * A client that sends `{"thinking":{"type":"enabled"}}` (ZCode's bundled rule
 * for deepseek-flash does, with `output_config.effort`) is refused by a strict
 * Anthropic endpoint — "enabled.budget_tokens: Field required". The budget comes
 * from the effort asked for, kept below `max_tokens` when that is smaller, as
 * the original's gateway does.
 */
const BUDGET_OF: Record<string, number> = { minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 24000, max: 32000 };

export function withThinkingBudget(body: Record<string, unknown>): Record<string, unknown> {
  const thinking = body["thinking"];
  if (!thinking || typeof thinking !== "object" || Array.isArray(thinking)) return body;
  const block = thinking as Record<string, unknown>;
  if (block["type"] !== "enabled") return body;
  if (typeof block["budget_tokens"] === "number" && (block["budget_tokens"] as number) > 0) return body;
  const config = body["output_config"];
  const effort = config && typeof config === "object" ? String((config as Record<string, unknown>)["effort"] ?? "") : "";
  let budget = BUDGET_OF[effort] ?? BUDGET_OF["medium"]!;
  const maxTokens = typeof body["max_tokens"] === "number" ? (body["max_tokens"] as number) : 0;
  if (maxTokens > 0 && budget >= maxTokens) {
    if (maxTokens > 2048) budget = maxTokens - 1024;
    else if (maxTokens > 1024) budget = maxTokens - 1;
    else return body;
  }
  return { ...body, thinking: { ...block, budget_tokens: budget } };
}

export function buildAnthropicRequest(ir: IrRequest, model: string): Json {
  const content: Json[] = [];
  for (const message of ir.messages) {
    for (const part of message.parts) {
      switch (part.type) {
        case "text":
          if (part.text) content.push({ role: message.role, content: [{ type: "text", text: part.text }] });
          break;
        case "image": {
          const block = part.data
            ? { type: "image", source: { type: "base64", media_type: part.mediaType, data: part.data } }
            : part.url
              ? { type: "image", source: { type: "url", url: part.url } }
              : undefined;
          if (block) content.push({ role: message.role, content: [block] });
          break;
        }
        case "reasoning":
          if (part.text) content.push({ role: "assistant", content: [{ type: "thinking", thinking: part.text, signature: part.signature ?? "" }] });
          break;
        case "tool_call":
          content.push({
            role: "assistant",
            content: [{ type: "tool_use", id: part.id, name: part.name, input: safeJson(part.arguments) }],
          });
          break;
        case "tool_result":
          content.push({
            role: "user",
            content: [
              {
                type: "tool_result",
                tool_use_id: part.toolCallId,
                is_error: part.isError === true,
                content: part.parts.map((p) => (p.type === "text" ? { type: "text", text: p.text } : { type: "text", text: "[image]" })),
              },
            ],
          });
          break;
      }
    }
  }

  const body: Json = {
    model,
    max_tokens: ir.maxTokens ?? 8192,
    messages: mergeAnthropicMessages(content),
    stream: ir.stream,
  };
  if (ir.system.length > 0) body.system = [{ type: "text", text: ir.system.join("\n\n") }];
  if (ir.tools.length > 0) {
    body.tools = ir.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }));
    const choice = ir.toolChoice;
    if (choice) {
      body.tool_choice =
        choice.mode === "tool"
          ? { type: "tool", name: choice.name }
          : choice.mode === "required"
            ? { type: "any" }
            : { type: choice.mode };
    }
  }
  if (ir.temperature !== undefined) body.temperature = ir.temperature;
  if (ir.topP !== undefined) body.top_p = ir.topP;
  if (ir.stop.length > 0) body.stop_sequences = ir.stop;
  return body;
}

/** Anthropic wants each role's blocks in one message, in order. */
function mergeAnthropicMessages(content: Json[]): Json[] {
  const out: Json[] = [];
  for (const message of content) {
    const last = out[out.length - 1];
    const blocks = asArray(message.content);
    if (last && last.role === message.role) {
      last.content = [...asArray(last.content), ...blocks];
      continue;
    }
    out.push({ role: message.role, content: [...blocks] });
  }
  return out;
}

export function parseAnthropicResponse(body: unknown): IrResponse {
  const b = asObject(body);
  const text: string[] = [];
  const reasoning: string[] = [];
  const toolCalls: IrToolCall[] = [];
  for (const raw of asArray(b.content)) {
    const block = asObject(raw);
    switch (str(block.type)) {
      case "text":
        text.push(str(block.text) ?? "");
        break;
      case "thinking":
        reasoning.push(str(block.thinking) ?? "");
        break;
      case "tool_use":
        toolCalls.push({
          type: "tool_call",
          id: str(block.id) ?? "",
          name: str(block.name) ?? "",
          arguments: JSON.stringify(block.input ?? {}),
        });
        break;
      default:
        break;
    }
  }
  const stop = str(b.stop_reason);
  const usage = asObject(b.usage);
  return {
    id: str(b.id) ?? "",
    model: str(b.model) ?? "",
    text: text.join(""),
    reasoning: reasoning.join(""),
    toolCalls,
    finish: anthropicFinish(stop),
    rawFinish: stop,
    usage: {
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(usage.cache_read_input_tokens),
      cacheWrite: num(usage.cache_creation_input_tokens),
    },
  };
}

export function buildAnthropicResponse(ir: IrResponse, model: string): Json {
  const content: Json[] = [];
  if (ir.reasoning) content.push({ type: "thinking", thinking: ir.reasoning, signature: "" });
  if (ir.text) content.push({ type: "text", text: ir.text });
  for (const call of ir.toolCalls) {
    content.push({ type: "tool_use", id: call.id, name: call.name, input: safeJson(call.arguments) });
  }
  if (content.length === 0) content.push({ type: "text", text: "" });
  return {
    id: ir.id || `msg_${Math.random().toString(36).slice(2, 12)}`,
    type: "message",
    role: "assistant",
    model,
    content,
    stop_reason: anthropicStop(ir),
    stop_sequence: null,
    usage: {
      input_tokens: ir.usage.input ?? 0,
      output_tokens: ir.usage.output ?? 0,
      cache_read_input_tokens: ir.usage.cacheRead ?? 0,
      cache_creation_input_tokens: ir.usage.cacheWrite ?? 0,
    },
  };
}

export async function* readAnthropicStream(events: AsyncIterable<{ event?: string; data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  const blocks = new Map<number, { kind: string; id?: string; name?: string }>();
  let finished = false;
  for await (const event of events) {
    if (!event.data || event.data === "[DONE]") continue;
    let payload: Json;
    try {
      payload = asObject(JSON.parse(event.data));
    } catch {
      continue;
    }
    const type = event.event ?? str(payload.type) ?? "";
    switch (type) {
      case "message_start": {
        const message = asObject(payload.message);
        yield { type: "start", id: str(message.id), model };
        const usage = asObject(message.usage);
        if (usage.input_tokens !== undefined) {
          yield { type: "usage", usage: { input: num(usage.input_tokens), cacheRead: num(usage.cache_read_input_tokens), cacheWrite: num(usage.cache_creation_input_tokens) } };
        }
        break;
      }
      case "content_block_start": {
        const index = num(payload.index) ?? 0;
        const block = asObject(payload.content_block);
        const kind = str(block.type) ?? "text";
        blocks.set(index, { kind, id: str(block.id), name: str(block.name) });
        if (kind === "tool_use") {
          yield { type: "tool_start", index, id: str(block.id) ?? `call_${index}`, name: str(block.name) ?? "" };
        }
        break;
      }
      case "content_block_delta": {
        const index = num(payload.index) ?? 0;
        const delta = asObject(payload.delta);
        const deltaType = str(delta.type);
        if (deltaType === "text_delta") yield { type: "text", text: str(delta.text) ?? "" };
        else if (deltaType === "thinking_delta") yield { type: "reasoning", text: str(delta.thinking) ?? "" };
        else if (deltaType === "input_json_delta") yield { type: "tool_args", index, delta: str(delta.partial_json) ?? "" };
        break;
      }
      case "content_block_stop": {
        const index = num(payload.index) ?? 0;
        const block = blocks.get(index);
        if (block?.kind === "tool_use") yield { type: "tool_end", index };
        break;
      }
      case "message_delta": {
        const usage = asObject(payload.usage);
        if (usage.output_tokens !== undefined) {
          yield { type: "usage", usage: { output: num(usage.output_tokens) } };
        }
        const stop = str(asObject(payload.delta).stop_reason);
        if (stop) {
          yield { type: "finish", finish: anthropicFinish(stop), raw: stop };
          finished = true;
        }
        break;
      }
      case "error": {
        yield { type: "error", message: str(asObject(payload.error).message) ?? "upstream error" };
        break;
      }
      case "ping":
        yield { type: "ping" };
        break;
      default:
        break;
    }
  }
  if (!finished) yield { type: "finish", finish: "stop" };
}

export async function* writeAnthropicStream(events: AsyncIterable<IrStreamEvent>, model: string, id: string): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const send = (event: string, data: Json): Uint8Array => encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const messageId = id || `msg_${Math.random().toString(36).slice(2, 12)}`;
  const startMessage = (usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }): Uint8Array =>
    send("message_start", {
      type: "message_start",
      message: {
        id: messageId,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage,
      },
    });
  // The vendor's counts arrive before the first block on some streams and at
  // the end on others: message_start is written at the first block, not now.
  let sentStart = false;
  const usageNow = () => ({
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cacheWrite,
  });

  let index = 0;
  let open: "text" | "reasoning" | "tool" | undefined;
  // A Chat stream can interleave two calls' arguments; each call keeps the
  // block it was opened in.
  const blockOfTool = new Map<number, number>();
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let sawTool = false;

  const openBlock = (kind: "text" | "reasoning" | "tool", tool?: { id: string; name: string }): Uint8Array => {
    const block =
      kind === "text"
        ? { type: "text", text: "" }
        : kind === "reasoning"
          ? { type: "thinking", thinking: "" }
          : { type: "tool_use", id: tool?.id ?? "", name: tool?.name ?? "", input: {} };
    return send("content_block_start", { type: "content_block_start", index, content_block: block });
  };
  const closeBlock = (): Uint8Array => send("content_block_stop", { type: "content_block_stop", index });

  for await (const event of events) {
    if (!sentStart && event.type !== "usage" && event.type !== "start") {
      sentStart = true;
      yield startMessage(usageNow());
    }
    switch (event.type) {
      case "text":
        if (open !== "text") {
          if (open) {
            yield closeBlock();
            index += 1;
          }
          open = "text";
          yield openBlock("text");
        }
        yield send("content_block_delta", { type: "content_block_delta", index, delta: { type: "text_delta", text: event.text } });
        break;
      case "reasoning":
        if (open !== "reasoning") {
          if (open) {
            yield closeBlock();
            index += 1;
          }
          open = "reasoning";
          yield openBlock("reasoning");
        }
        yield send("content_block_delta", { type: "content_block_delta", index, delta: { type: "thinking_delta", thinking: event.text } });
        break;
      case "tool_start":
        if (open) {
          yield closeBlock();
          index += 1;
        }
        open = "tool";
        sawTool = true;
        blockOfTool.set(event.index, index);
        yield openBlock("tool", { id: event.id, name: event.name });
        break;
      case "tool_args": {
        const block = blockOfTool.get(event.index);
        if (block === undefined) break;
        yield send("content_block_delta", {
          type: "content_block_delta",
          index: block,
          delta: { type: "input_json_delta", partial_json: event.delta },
        });
        break;
      }
      case "tool_end": {
        const block = blockOfTool.get(event.index);
        if (block === undefined) break;
        yield send("content_block_stop", { type: "content_block_stop", index: block });
        blockOfTool.delete(event.index);
        // The block that just stopped is the open one: a later tool_start or
        // the finish handler must not close it a second time.
        if (open === "tool" && block === index) {
          open = undefined;
          index += 1;
        }
        break;
      }
      case "usage":
        inputTokens = event.usage.input ?? inputTokens;
        outputTokens = event.usage.output ?? outputTokens;
        cacheRead = event.usage.cacheRead ?? cacheRead;
        cacheWrite = event.usage.cacheWrite ?? cacheWrite;
        break;
      case "start":
        break;
      case "finish": {
        if (open) {
          yield closeBlock();
          open = undefined;
        }
        yield send("message_delta", {
          type: "message_delta",
          delta: { stop_reason: anthropicStopOf(event.finish, open === "tool" || sawTool) },
          usage: { input_tokens: inputTokens, output_tokens: outputTokens },
        });
        yield send("message_stop", { type: "message_stop" });
        break;
      }
      case "error":
        yield send("error", { type: "error", error: { type: "api_error", message: event.message } });
        break;
      case "ping":
        yield send("ping", { type: "ping" });
        break;
      default:
        break;
    }
  }
  if (!sentStart) yield startMessage(usageNow());
}

/** The stop reason a finished stream reports, from its normalized finish. */
function anthropicStopOf(finish: IrResponse["finish"], hadTools: boolean): string {
  if (finish === "tool_calls" || (finish === "stop" && hadTools)) return "tool_use";
  if (finish === "length") return "max_tokens";
  if (finish === "content_filter") return "refusal";
  return "end_turn";
}

function anthropicStop(ir: IrResponse): string {
  if (ir.finish === "tool_calls" || ir.toolCalls.length > 0) return "tool_use";
  if (ir.finish === "length") return "max_tokens";
  if (ir.finish === "content_filter") return "refusal";
  return "end_turn";
}

function anthropicFinish(stop: string | undefined): IrResponse["finish"] {
  switch (stop) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "tool_use":
      return "tool_calls";
    case "refusal":
      return "content_filter";
    default:
      return "stop";
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

