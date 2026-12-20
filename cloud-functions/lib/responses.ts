/**
 * OpenAI Responses, both directions.
 *
 * Codex speaks Responses; magpie answers it on chat and Anthropic providers
 * by translating here. The read side also serves `GET /v1/responses` (a
 * stored response) as far as the gateway can without one.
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
        messages.push({
          role: "assistant",
          parts: [
            {
              type: "tool_call",
              id: str(item.call_id) ?? str(item.id) ?? "",
              name: str(item.name) ?? "",
              arguments: str(item.arguments) ?? "{}",
            },
          ],
        });
        continue;
      }
      if (type === "function_call_output") {
        const output = item.output;
        const parts: IrContentPart[] =
          typeof output === "string" ? [{ type: "text", text: output }] : contentParts(output);
        messages.push({ role: "user", parts: [{ type: "tool_result", toolCallId: str(item.call_id) ?? "", parts }] });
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
      messages.push({ role: role === "assistant" ? "assistant" : "user", parts });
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
  if (ir.maxTokens !== undefined) body.max_output_tokens = ir.maxTokens;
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
    const type = str(item.type);
    if (type === "function_call") {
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
      const body = str(content.text);
      if (!body) continue;
      if (str(content.type) === "reasoning_text" || str(item.type) === "reasoning") reasoning.push(body);
      else text.push(body);
    }
    const summary = asArray(item.summary);
    for (const rawSummary of summary) {
      const part = str(asObject(rawSummary).text);
      if (part) reasoning.push(part);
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
    output.push({
      type: "reasoning",
      id: `rs_${Math.random().toString(36).slice(2, 12)}`,
      summary: [{ type: "summary_text", text: ir.reasoning }],
    });
  }
  if (ir.text || ir.toolCalls.length === 0) {
    output.push({
      type: "message",
      id: `msg_${Math.random().toString(36).slice(2, 12)}`,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: ir.text, annotations: [] }],
    });
  }
  for (const call of ir.toolCalls) {
    output.push({
      type: "function_call",
      id: `fc_${Math.random().toString(36).slice(2, 12)}`,
      call_id: call.id,
      name: call.name,
      arguments: call.arguments,
      status: "completed",
    });
  }
  return {
    id: ir.id || `resp_${Math.random().toString(36).slice(2, 14)}`,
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

export async function* readResponsesStream(events: AsyncIterable<{ event?: string; data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  const tools = new Map<number, { id: string; name: string }>();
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
          const index = num(payload.output_index) ?? tools.size;
          tools.set(index, { id: str(item.call_id) ?? str(item.id) ?? `call_${index}`, name: str(item.name) ?? "" });
          yield { type: "tool_start", index, id: str(item.call_id) ?? `call_${index}`, name: str(item.name) ?? "" };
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
        yield { type: "finish", finish: type === "response.incomplete" ? "length" : "stop", raw: str(response.status) };
        break;
      }
      case "response.failed": {
        yield { type: "error", message: str(asObject(asObject(payload.response).error).message) ?? "response failed" };
        break;
      }
      default:
        break;
    }
  }
}

export async function* writeResponsesStream(events: AsyncIterable<IrStreamEvent>, model: string, id: string): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const responseId = id || `resp_${Math.random().toString(36).slice(2, 14)}`;
  const send = (type: string, payload: Json): Uint8Array =>
    encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);

  const shell = (status: string): Json => ({
    id: responseId,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    model,
    status,
    output: [],
  });

  yield send("response.created", { response: shell("in_progress") });

  let messageIndex = 0;
  let textOpen = false;
  let reasoningOpen = false;
  let toolIndex: number | undefined;
  let outputIndex = 0;
  const completed: Json[] = [];
  let usage: IrUsage = {};
  let finish: IrStreamEvent = { type: "finish", finish: "stop" };

  const openMessage = (): Uint8Array =>
    send("response.output_item.added", {
      output_index: messageIndex,
      item: { id: `msg_${Math.random().toString(36).slice(2, 12)}`, type: "message", role: "assistant", status: "in_progress", content: [] },
    });

  for await (const event of events) {
    switch (event.type) {
      case "text":
        if (!textOpen) {
          yield openMessage();
          yield send("response.content_part.added", {
            item_id: `msg_${messageIndex}`,
            output_index: messageIndex,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          });
          textOpen = true;
        }
        yield send("response.output_text.delta", { item_id: `msg_${messageIndex}`, output_index: messageIndex, content_index: 0, delta: event.text });
        break;
      case "reasoning":
        if (!reasoningOpen) {
          reasoningOpen = true;
          yield send("response.output_item.added", {
            output_index: outputIndex++,
            item: { id: `rs_${Math.random().toString(36).slice(2, 12)}`, type: "reasoning", summary: [] },
          });
        }
        yield send("response.reasoning_summary_text.delta", { output_index: outputIndex - 1, delta: event.text });
        break;
      case "tool_start":
        toolIndex = outputIndex++;
        yield send("response.output_item.added", {
          output_index: toolIndex,
          item: { id: `fc_${event.index}`, type: "function_call", call_id: event.id, name: event.name, arguments: "", status: "in_progress" },
        });
        break;
      case "tool_args":
        yield send("response.function_call_arguments.delta", { output_index: toolIndex ?? 0, delta: event.delta });
        break;
      case "tool_end":
        yield send("response.function_call_arguments.done", { output_index: toolIndex ?? 0 });
        break;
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

  if (textOpen) {
    completed.push({
      id: `msg_${messageIndex}`,
      type: "message",
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "", annotations: [] }],
    });
  }
  if (finish.type === "finish" && finish.finish === "tool_calls") {
    completed.push({ id: "fc_0", type: "function_call", status: "completed" });
  }
  yield send("response.completed", {
    response: {
      ...shell(finish.type === "finish" && finish.finish === "length" ? "incomplete" : "completed"),
      output: completed,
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
