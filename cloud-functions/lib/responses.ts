/**
 * OpenAI Responses, both directions.
 *
 * Codex speaks Responses; magpie answers it on chat and Anthropic providers
 * by translating here.
 */
import type { IrContentPart, IrMessage, IrPart, IrRequest, IrResponse, IrStreamEvent, IrToolCall, IrUsage } from "./ir.js";
import { imageFromUrl, normaliseParameters } from "./ir.js";

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function contentParts(content: unknown): IrContentPart[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  const parts: IrContentPart[] = [];
  for (const raw of asArray(content)) {
    const part = asObject(raw);
    const type = str(part.type);
    if (type === "input_text" || type === "output_text" || type === "text" || type === "summary_text") {
      const text = str(part.text);
      if (text) parts.push({ type: "text", text });
    } else if (type === "input_image") {
      const url = str(part.image_url) ?? str(asObject(part.image_url).url);
      const image = url ? imageFromUrl(url) : undefined;
      if (image) parts.push(image);
    }
  }
  return parts;
}

export function parseResponsesRequest(body: unknown): IrRequest {
  const b = asObject(body);
  const system: string[] = [];
  const instructions = b.instructions;
  if (typeof instructions === "string" && instructions) system.push(instructions);

  const messages: IrMessage[] = [];
  const input = b.input;
  if (typeof input === "string") {
    if (input) messages.push({ role: "user", parts: [{ type: "text", text: input }] });
  } else {
    for (const raw of asArray(input)) {
      const item = asObject(raw);
      const type = str(item.type);
      if (type === "function_call") {
        const call: IrPart = {
          type: "tool_call",
          id: str(item.call_id) ?? str(item.id) ?? "",
          name: str(item.name) ?? "",
          arguments: str(item.arguments) ?? "{}",
        };
        // Responses lists a batch as one item per call; Chat wants the whole
        // batch in one assistant turn, followed by its results.
        const last = messages[messages.length - 1];
        if (last && last.role === "assistant" && last.parts.every((part) => part.type === "tool_call" || part.type === "reasoning")) {
          last.parts.push(call);
        } else {
          messages.push({ role: "assistant", parts: [call] });
        }
        continue;
      }
      if (type === "function_call_output") {
        const output = item.output;
        const parts: IrContentPart[] = typeof output === "string" ? [{ type: "text", text: output }] : contentParts(output);
        pushUser(messages, { type: "tool_result", toolCallId: str(item.call_id) ?? "", parts });
        continue;
      }
      const role = str(item.role) ?? (type === "message" ? str(item.role) : undefined) ?? "user";
      if (role === "system" || role === "developer") {
        const text = contentParts(item.content).map((p) => (p.type === "text" ? p.text : "")).join("");
        if (text) system.push(text);
        continue;
      }
      const parts: IrPart[] = contentParts(item.content);
      const reasoning = str(item.reasoning_content) ?? str(asObject(item.reasoning).text);
      if (reasoning) parts.unshift({ type: "reasoning", text: reasoning });
      if (parts.length === 0) continue;
      if (role === "assistant") messages.push({ role: "assistant", parts });
      else pushUser(messages, ...parts);
    }
  }

  const tools = asArray(b.tools)
    .map((raw) => asObject(raw))
    .filter((tool) => str(tool.type) === "function" || tool.name !== undefined)
    .map((tool) => ({
      name: str(tool.name) ?? str(asObject(tool.function).name) ?? "",
      description: str(tool.description) ?? str(asObject(tool.function).description),
      parameters: normaliseParameters(tool.parameters ?? asObject(tool.function).parameters),
    }))
    .filter((tool) => tool.name !== "");

  const rawChoice = b.tool_choice;
  let toolChoice: IrRequest["toolChoice"];
  if (typeof rawChoice === "string") {
    if (rawChoice === "auto" || rawChoice === "none" || rawChoice === "required") toolChoice = { mode: rawChoice };
  } else if (rawChoice && typeof rawChoice === "object") {
    const name = str(asObject(rawChoice).name);
    if (name) toolChoice = { mode: "tool", name };
  }

  return {
    model: str(b.model) ?? "",
    system,
    messages,
    tools,
    toolChoice,
    maxTokens: num(b.max_output_tokens),
    temperature: num(b.temperature),
    topP: num(b.top_p),
    stop: [],
    stream: b.stream === true,
    reasoningEffort: str(asObject(b.reasoning).effort),
  };
}

function pushUser(messages: IrMessage[], ...parts: IrPart[]): void {
  const last = messages[messages.length - 1];
  if (last && last.role === "user") last.parts.push(...parts);
  else messages.push({ role: "user", parts });
}

export function buildResponsesRequest(ir: IrRequest, model: string): Json {
  const input: Json[] = [];
  for (const message of ir.messages) {
    const text: string[] = [];
    const images: Json[] = [];
    for (const part of message.parts) {
      switch (part.type) {
        case "text":
          if (part.text) text.push(part.text);
          break;
        case "image": {
          const url = part.data ? `data:${part.mediaType};base64,${part.data}` : part.url;
          if (url) images.push({ type: "input_image", image_url: url });
          break;
        }
        case "tool_call":
          input.push({ type: "function_call", call_id: part.id, name: part.name, arguments: part.arguments });
          break;
        case "tool_result": {
          const output = part.parts.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n");
          input.push({ type: "function_call_output", call_id: part.toolCallId, output });
          break;
        }
        case "reasoning":
          break;
      }
    }
    if (text.length === 0 && images.length === 0) continue;
    const content: Json[] = text.map((t) => ({ type: message.role === "assistant" ? "output_text" : "input_text", text: t }));
    content.push(...images);
    input.push({ role: message.role, content });
  }

  const body: Json = { model, input, stream: ir.stream };
  if (ir.system.length > 0) body.instructions = ir.system.join("\n\n");
  if (ir.tools.length > 0) {
    body.tools = ir.tools.map((tool) => ({ type: "function", name: tool.name, description: tool.description, parameters: tool.parameters }));
    const choice = ir.toolChoice;
    if (choice) body.tool_choice = choice.mode === "tool" ? { type: "function", name: choice.name } : choice.mode;
  }
  // A reply asked to be shorter than the API allows is asked for the least it
  // takes: `max_output_tokens: 1` is a 400 (upstream #6069).
  if (ir.maxTokens !== undefined) body.max_output_tokens = Math.max(16, Math.round(ir.maxTokens));
  if (ir.temperature !== undefined) body.temperature = ir.temperature;
  if (ir.topP !== undefined) body.top_p = ir.topP;
  if (ir.reasoningEffort) body.reasoning = { effort: ir.reasoningEffort, summary: "auto" };
  if (ir.stream) body.store = false;
  return body;
}

export function parseResponsesResponse(body: unknown): IrResponse {
  const b = asObject(body);
  const text: string[] = [];
  const reasoning: string[] = [];
  const toolCalls: IrToolCall[] = [];
  for (const raw of asArray(b.output)) {
    const item = asObject(raw);
    if (str(item.type) === "function_call") {
      toolCalls.push({
        type: "tool_call",
        id: str(item.call_id) ?? str(item.id) ?? "",
        name: str(item.name) ?? "",
        arguments: str(item.arguments) ?? "{}",
      });
      continue;
    }
    for (const rawContent of asArray(item.content)) {
      const content = asObject(rawContent);
      const words = str(content.text);
      if (!words) continue;
      if (str(content.type) === "reasoning_text" || str(item.type) === "reasoning") reasoning.push(words);
      else text.push(words);
    }
    for (const rawSummary of asArray(item.summary)) {
      const words = str(asObject(rawSummary).text);
      if (words) reasoning.push(words);
    }
  }
  const usage = asObject(b.usage);
  const status = str(b.status) ?? str(asObject(b.incomplete_details).reason);
  return {
    id: str(b.id) ?? "",
    model: str(b.model) ?? "",
    text: text.join(""),
    reasoning: reasoning.join(""),
    toolCalls,
    finish: status === "incomplete" ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop",
    rawFinish: status,
    usage: {
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(asObject(usage.input_tokens_details).cached_tokens),
      reasoning: num(asObject(usage.output_tokens_details).reasoning_tokens),
    },
  };
}

export function buildResponsesResponse(ir: IrResponse, model: string): Json {
  const output: Json[] = [];
  if (ir.reasoning) {
    output.push({ type: "reasoning", id: `rs_${random()}`, summary: [{ type: "summary_text", text: ir.reasoning }] });
  }
  if (ir.text || ir.toolCalls.length === 0) {
    output.push({
      type: "message",
      id: `msg_${random()}`,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: ir.text, annotations: [] }],
    });
  }
  for (const call of ir.toolCalls) {
    output.push({
      type: "function_call",
      id: `fc_${random()}`,
      call_id: call.id,
      name: call.name,
      arguments: call.arguments,
      status: "completed",
    });
  }
  return {
    id: ir.id || `resp_${random()}`,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model,
    status: ir.finish === "length" ? "incomplete" : "completed",
    output,
    parallel_tool_calls: true,
    usage: {
      input_tokens: ir.usage.input ?? 0,
      output_tokens: ir.usage.output ?? 0,
      total_tokens: (ir.usage.input ?? 0) + (ir.usage.output ?? 0),
      input_tokens_details: { cached_tokens: ir.usage.cacheRead ?? 0 },
      output_tokens_details: { reasoning_tokens: ir.usage.reasoning ?? 0 },
    },
    ...(ir.finish === "length" ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
  };
}

function random(): string {
  return Math.random().toString(36).slice(2, 12);
}

export async function* readResponsesStream(events: AsyncIterable<{ event?: string; data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  const calls = new Map<number, { id: string; name: string }>();
  let terminal = false;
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
      case "response.created": {
        const response = asObject(payload.response);
        yield { type: "start", id: str(response.id), model };
        break;
      }
      case "response.output_item.added": {
        const item = asObject(payload.item);
        if (str(item.type) === "function_call") {
          const index = num(payload.output_index) ?? calls.size;
          const id = str(item.call_id) ?? str(item.id) ?? `call_${index}`;
          calls.set(index, { id, name: str(item.name) ?? "" });
          yield { type: "tool_start", index, id, name: str(item.name) ?? "" };
        }
        break;
      }
      case "response.function_call_arguments.delta": {
        const index = num(payload.output_index) ?? 0;
        yield { type: "tool_args", index, delta: str(payload.delta) ?? "" };
        break;
      }
      case "response.function_call_arguments.done": {
        const index = num(payload.output_index) ?? 0;
        yield { type: "tool_end", index };
        break;
      }
      case "response.output_text.delta":
        yield { type: "text", text: str(payload.delta) ?? "" };
        break;
      case "response.reasoning_summary_text.delta":
      case "response.reasoning_text.delta":
        yield { type: "reasoning", text: str(payload.delta) ?? "" };
        break;
      case "response.completed":
      case "response.incomplete": {
        const response = asObject(payload.response);
        const usage = asObject(response.usage);
        yield {
          type: "usage",
          usage: {
            input: num(usage.input_tokens),
            output: num(usage.output_tokens),
            cacheRead: num(asObject(usage.input_tokens_details).cached_tokens),
            reasoning: num(asObject(usage.output_tokens_details).reasoning_tokens),
          },
        };
        // A response that carried function calls is a tool turn whatever the
        // status says: a client dispatches on this, not on `completed`.
        const finish = type === "response.incomplete" ? "length" : calls.size > 0 ? "tool_calls" : "stop";
        terminal = true;
        yield { type: "finish", finish, raw: str(response.status) };
        break;
      }
      case "response.failed": {
        terminal = true;
        yield { type: "error", message: str(asObject(asObject(payload.response).error).message) ?? "response failed" };
        break;
      }
      default:
        break;
    }
  }
  // A stream that ends without a terminal event is a broken turn, not a
  // finished one: the client is told, so it retries instead of keeping half an
  // answer (upstream #9368).
  if (!terminal) yield { type: "error", message: "the response stream ended without a terminal event" };
}

interface StreamItem {
  id: string;
  kind: "message" | "reasoning" | "function_call";
  outputIndex: number;
  text: string;
  callId?: string;
  name?: string;
}

export async function* writeResponsesStream(events: AsyncIterable<IrStreamEvent>, model: string, id: string): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const responseId = id || `resp_${random()}`;
  const send = (type: string, payload: Json): Uint8Array =>
    encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
  const shell = (status: string, output: Json[] = []): Json => ({
    id: responseId,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model,
    status,
    output,
  });

  yield send("response.created", { response: shell("in_progress") });

  const items: StreamItem[] = [];
  const byTool = new Map<number, StreamItem>();
  let message: StreamItem | undefined;
  let reasoning: StreamItem | undefined;
  let usage: IrUsage = {};
  let finish: IrStreamEvent = { type: "finish", finish: "stop" };

  for await (const event of events) {
    switch (event.type) {
      case "text": {
        if (!message) {
          message = { id: `msg_${random()}`, kind: "message", outputIndex: items.length, text: "" };
          items.push(message);
          yield send("response.output_item.added", {
            output_index: message.outputIndex,
            item: { id: message.id, type: "message", role: "assistant", status: "in_progress", content: [] },
          });
          yield send("response.content_part.added", {
            item_id: message.id,
            output_index: message.outputIndex,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          });
        }
        message.text += event.text;
        yield send("response.output_text.delta", {
          item_id: message.id,
          output_index: message.outputIndex,
          content_index: 0,
          delta: event.text,
        });
        break;
      }
      case "reasoning": {
        if (!reasoning) {
          reasoning = { id: `rs_${random()}`, kind: "reasoning", outputIndex: items.length, text: "" };
          items.push(reasoning);
          yield send("response.output_item.added", {
            output_index: reasoning.outputIndex,
            item: { id: reasoning.id, type: "reasoning", summary: [] },
          });
        }
        reasoning.text += event.text;
        yield send("response.reasoning_summary_text.delta", {
          item_id: reasoning.id,
          output_index: reasoning.outputIndex,
          summary_index: 0,
          delta: event.text,
        });
        break;
      }
      case "tool_start": {
        const item: StreamItem = {
          id: `fc_${random()}`,
          kind: "function_call",
          outputIndex: items.length,
          text: "",
          callId: event.id,
          name: event.name,
        };
        items.push(item);
        byTool.set(event.index, item);
        yield send("response.output_item.added", {
          output_index: item.outputIndex,
          item: { id: item.id, type: "function_call", call_id: event.id, name: event.name, arguments: "", status: "in_progress" },
        });
        break;
      }
      case "tool_args": {
        const item = byTool.get(event.index);
        if (!item) break;
        item.text += event.delta;
        yield send("response.function_call_arguments.delta", {
          item_id: item.id,
          output_index: item.outputIndex,
          delta: event.delta,
        });
        break;
      }
      case "usage":
        usage = { ...usage, ...event.usage };
        break;
      case "finish":
        finish = event;
        break;
      case "error":
        yield send("response.failed", { response: { ...shell("failed"), error: { message: event.message, code: "upstream_error" } } });
        break;
      default:
        break;
    }
  }

  // Every item is closed as it stands, and the terminal response carries the
  // same items: a client that reads only that event still has the answer.
  const output: Json[] = [];
  for (const item of items) {
    const done = itemJson(item);
    output.push(done);
    yield send("response.output_item.done", { output_index: item.outputIndex, item: done });
  }

  const status = finish.type === "finish" && finish.finish === "length" ? "incomplete" : "completed";
  yield send("response.completed", {
    response: {
      ...shell(status, output),
      usage: {
        input_tokens: usage.input ?? 0,
        output_tokens: usage.output ?? 0,
        total_tokens: (usage.input ?? 0) + (usage.output ?? 0),
        input_tokens_details: { cached_tokens: usage.cacheRead ?? 0 },
        output_tokens_details: { reasoning_tokens: usage.reasoning ?? 0 },
      },
    },
  });
}

function itemJson(item: StreamItem): Json {
  if (item.kind === "message") {
    return { id: item.id, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: item.text, annotations: [] }] };
  }
  if (item.kind === "reasoning") {
    return { id: item.id, type: "reasoning", summary: [{ type: "summary_text", text: item.text }] };
  }
  return {
    id: item.id,
    type: "function_call",
    call_id: item.callId ?? item.id,
    name: item.name ?? "",
    arguments: item.text,
    status: "completed",
  };
}
