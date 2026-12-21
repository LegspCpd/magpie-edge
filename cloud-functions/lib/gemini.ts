/**
 * Google Gemini's generateContent, both directions.
 *
 * magpie serves Gemini's API to Gemini CLI and to anything else that points
 * `GOOGLE_GEMINI_BASE_URL` at it, and speaks it upstream at a Gemini
 * provider, Vertex AI and Google's Code Assist.
 */
import type { IrContentPart, IrMessage, IrPart, IrRequest, IrResponse, IrStreamEvent, IrToolCall, IrUsage } from "./ir.js";
import { normaliseParameters } from "./ir.js";

type Json = Record<string, unknown>;

const asObject = (value: unknown): Json => (value && typeof value === "object" ? (value as Json) : {});
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function textOfParts(parts: unknown): IrContentPart[] {
  const out: IrContentPart[] = [];
  for (const raw of asArray(parts)) {
    const part = asObject(raw);
    const text = str(part.text);
    if (text) out.push({ type: "text", text });
    const inline = asObject(part.inlineData ?? part.inline_data);
    const data = str(inline.data);
    if (data) out.push({ type: "image", mediaType: str(inline.mimeType ?? inline.mime_type) ?? "image/png", data });
  }
  return out;
}

export function parseGeminiRequest(body: unknown): IrRequest {
  const b = asObject(body);
  const system: string[] = [];
  // Gemini names a result by its function, not by the id a call carried, so
  // each name is remembered with the id it was called under.
  const idByName = new Map<string, string>();
  const systemParts = asObject(b.systemInstruction ?? b.system_instruction).parts;
  for (const part of textOfParts(systemParts)) if (part.type === "text") system.push(part.text);

  const messages: IrMessage[] = [];
  for (const raw of asArray(b.contents)) {
    const content = asObject(raw);
    const role = str(content.role) === "model" ? "assistant" : "user";
    const parts: IrPart[] = [];
    for (const rawPart of asArray(content.parts)) {
      const part = asObject(rawPart);
      const text = str(part.text);
      if (text) {
        parts.push(isThought(part) ? { type: "reasoning", text, signature: str(part.thoughtSignature) } : { type: "text", text });
        continue;
      }
      const inline = asObject(part.inlineData ?? part.inline_data);
      const data = str(inline.data);
      if (data) {
        parts.push({ type: "image", mediaType: str(inline.mimeType ?? inline.mime_type) ?? "image/png", data });
        continue;
      }
      const call = asObject(part.functionCall ?? part.function_call);
      if (call.name) {
        const name = str(call.name) ?? "";
        const id = str(call.id) ?? `call_${parts.length}`;
        idByName.set(name, id);
        parts.push({ type: "tool_call", id, name, arguments: JSON.stringify(call.args ?? {}) });
        continue;
      }
      const response = asObject(part.functionResponse ?? part.function_response);
      if (response.name) {
        const name = str(response.name) ?? "";
        parts.push({
          type: "tool_result",
          toolCallId: str(response.id) ?? idByName.get(name) ?? name,
          parts: [{ type: "text", text: JSON.stringify(response.response ?? {}) }],
        });
      }
    }
    if (parts.length === 0) continue;
    const last = messages[messages.length - 1];
    if (last && last.role === role) last.parts.push(...parts);
    else messages.push({ role, parts });
  }

  const tools: IrRequest["tools"] = [];
  for (const raw of asArray(b.tools)) {
    for (const rawDecl of asArray(asObject(raw).functionDeclarations ?? asObject(raw).function_declarations)) {
      const decl = asObject(rawDecl);
      const name = str(decl.name);
      if (name) tools.push({ name, description: str(decl.description), parameters: normaliseParameters(decl.parameters) });
    }
  }

  const generation = asObject(b.generationConfig ?? b.generation_config);
  const thinking = asObject(generation.thinkingConfig ?? generation.thinking_config);
  const budget = num(thinking.thinkingBudget ?? thinking.thinking_budget);
  const effort = budget === undefined ? undefined : budget === 0 ? "minimal" : budget < 1024 ? "low" : budget < 8192 ? "medium" : "high";

  return {
    model: str(b.model) ?? "",
    system,
    messages,
    tools,
    maxTokens: num(generation.maxOutputTokens ?? generation.max_output_tokens),
    temperature: num(generation.temperature),
    topP: num(generation.topP ?? generation.top_p),
    stop: asArray(generation.stopSequences ?? generation.stop_sequences).map((s) => str(s)).filter((s): s is string => !!s),
    stream: b.stream === true,
    reasoningEffort: effort,
  };
}

export function buildGeminiRequest(ir: IrRequest, model: string): Json {
  const contents: Json[] = [];
  // A result answers the call it came from, and Gemini matches the two by
  // function name, so each id is remembered with the name it was called under.
  const nameById = new Map<string, string>();
  for (const message of ir.messages) {
    const parts: Json[] = [];
    for (const part of message.parts) {
      switch (part.type) {
        case "text":
          if (part.text) parts.push({ text: part.text });
          break;
        case "image":
          if (part.data) parts.push({ inlineData: { mimeType: part.mediaType, data: part.data } });
          break;
        case "reasoning":
          if (part.text) parts.push({ text: part.text, thought: true, ...(part.signature ? { thoughtSignature: part.signature } : {}) });
          break;
        case "tool_call":
          nameById.set(part.id, part.name);
          parts.push({ functionCall: { name: part.name, args: safeJson(part.arguments) } });
          break;
        case "tool_result":
          parts.push({
            functionResponse: {
              name: nameById.get(part.toolCallId) ?? part.toolCallId,
              response: { content: part.parts.map((p) => (p.type === "text" ? p.text : "[image]")).join("\n") },
            },
          });
          break;
      }
    }
    if (parts.length === 0) continue;
    const role = message.role === "assistant" ? "model" : "user";
    const last = contents[contents.length - 1];
    if (last && last.role === role) parts.push(...(asArray(last.parts) as Json[]));
    else contents.push({ role, parts });
    if (last && last.role === role) last.parts = parts;
  }

  const body: Json = { contents };
  if (ir.system.length > 0) body.systemInstruction = { parts: [{ text: ir.system.join("\n\n") }] };
  if (ir.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: ir.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
      },
    ];
  }
  const generation: Json = {};
  if (ir.maxTokens !== undefined) generation.maxOutputTokens = ir.maxTokens;
  if (ir.temperature !== undefined) generation.temperature = ir.temperature;
  if (ir.topP !== undefined) generation.topP = ir.topP;
  if (ir.stop.length > 0) generation.stopSequences = ir.stop;
  if (ir.reasoningEffort) {
    const budget = ir.reasoningEffort === "minimal" ? 0 : ir.reasoningEffort === "low" ? 1024 : ir.reasoningEffort === "medium" ? 8192 : 24576;
    generation.thinkingConfig = { thinkingBudget: budget, includeThoughts: true };
  }
  if (Object.keys(generation).length > 0) body.generationConfig = generation;
  void model;
  return body;
}

export function parseGeminiResponse(body: unknown): IrResponse {
  const b = asObject(body);
  const candidate = asObject(asArray(b.candidates)[0]);
  const content = asObject(candidate.content);
  const text: string[] = [];
  const reasoning: string[] = [];
  const toolCalls: IrToolCall[] = [];
  const signatures: (string | undefined)[] = [];
  for (const raw of asArray(content.parts)) {
    const part = asObject(raw);
    const thought = isThought(part);
    const words = str(part.text);
    if (words) {
      if (thought) reasoning.push(words);
      else text.push(words);
    }
    const call = asObject(part.functionCall ?? part.function_call);
    if (call.name) {
      toolCalls.push({
        type: "tool_call",
        id: str(call.id) ?? `call_${toolCalls.length}`,
        name: str(call.name) ?? "",
        arguments: JSON.stringify(call.args ?? {}),
      });
      signatures.push(str(part.thoughtSignature) ?? str(part.thought_signature));
    }
  }
  const usage = asObject(b.usageMetadata ?? b.usage_metadata);
  const finish = str(candidate.finishReason ?? candidate.finish_reason);
  return {
    id: str(b.responseId ?? b.response_id) ?? "",
    model: str(b.modelVersion ?? b.model_version) ?? "",
    text: text.join(""),
    reasoning: reasoning.join(""),
    toolCalls,
    finish: geminiFinish(finish, toolCalls.length > 0),
    rawFinish: finish,
    usage: {
      input: num(usage.promptTokenCount ?? usage.prompt_token_count),
      output: num(usage.candidatesTokenCount ?? usage.candidates_token_count),
      cacheRead: num(usage.cachedContentTokenCount ?? usage.cached_content_token_count),
      reasoning: num(usage.thoughtsTokenCount ?? usage.thoughts_token_count),
    },
    signatures,
  };
}

export function buildGeminiResponse(ir: IrResponse, model: string): Json {
  const parts: Json[] = [];
  if (ir.reasoning) parts.push({ text: ir.reasoning, thought: true });
  if (ir.text) parts.push({ text: ir.text });
  ir.toolCalls.forEach((call, index) => {
    const signature = ir.signatures?.[index];
    parts.push({
      functionCall: { name: call.name, args: safeJson(call.arguments) },
      ...(signature ? { thoughtSignature: signature } : {}),
    });
  });
  if (parts.length === 0) parts.push({ text: "" });
  return {
    candidates: [
      {
        content: { role: "model", parts },
        finishReason: geminiWord(ir),
        index: 0,
      },
    ],
    usageMetadata: {
      promptTokenCount: ir.usage.input ?? 0,
      candidatesTokenCount: ir.usage.output ?? 0,
      totalTokenCount: (ir.usage.input ?? 0) + (ir.usage.output ?? 0),
      cachedContentTokenCount: ir.usage.cacheRead ?? 0,
      thoughtsTokenCount: ir.usage.reasoning ?? 0,
    },
    modelVersion: model,
  };
}

export async function* readGeminiStream(events: AsyncIterable<{ data: string }>, model: string): AsyncGenerator<IrStreamEvent> {
  let toolIndex = -1;
  let finish: string | undefined;
  let started = false;
  for await (const event of events) {
    if (!event.data || event.data === "[DONE]") continue;
    let payload: Json;
    try {
      payload = asObject(JSON.parse(event.data));
    } catch {
      continue;
    }
    if (!started) {
      started = true;
      yield { type: "start", model };
    }
    const usage = asObject(payload.usageMetadata ?? payload.usage_metadata);
    if (usage.promptTokenCount !== undefined || usage.candidatesTokenCount !== undefined) {
      yield {
        type: "usage",
        usage: {
          input: num(usage.promptTokenCount ?? usage.prompt_token_count),
          output: num(usage.candidatesTokenCount ?? usage.candidates_token_count),
          cacheRead: num(usage.cachedContentTokenCount ?? usage.cached_content_token_count),
          reasoning: num(usage.thoughtsTokenCount ?? usage.thoughts_token_count),
        },
      };
    }
    for (const rawCandidate of asArray(payload.candidates)) {
      const candidate = asObject(rawCandidate);
      const content = asObject(candidate.content);
      for (const rawPart of asArray(content.parts)) {
        const part = asObject(rawPart);
        const words = str(part.text);
        if (words) {
          if (isThought(part)) yield { type: "reasoning", text: words, signature: str(part.thoughtSignature) };
          else yield { type: "text", text: words };
        }
        const call = asObject(part.functionCall ?? part.function_call);
        if (call.name) {
          toolIndex += 1;
          yield { type: "tool_start", index: toolIndex, id: str(call.id) ?? `call_${toolIndex}`, name: str(call.name) ?? "" };
          yield { type: "tool_args", index: toolIndex, delta: JSON.stringify(call.args ?? {}) };
          yield { type: "tool_end", index: toolIndex };
        }
      }
      const reason = str(candidate.finishReason ?? candidate.finish_reason);
      if (reason && reason !== "FINISH_REASON_UNSPECIFIED") finish = reason;
    }
  }
  if (finish) yield { type: "finish", finish: geminiFinish(finish, toolIndex >= 0), raw: finish };
  else yield { type: "finish", finish: toolIndex >= 0 ? "tool_calls" : "stop" };
}

export async function* writeGeminiStream(events: AsyncIterable<IrStreamEvent>, model: string): AsyncGenerator<Uint8Array> {
  const encoder = new TextEncoder();
  const chunk = (candidate: Json, usage?: Json): Uint8Array =>
    encoder.encode(`data: ${JSON.stringify({ candidates: [candidate], ...(usage ? { usageMetadata: usage } : {}), modelVersion: model })}\n\n`);

  let sawTool = false;
  // Arguments stream as JSON fragments; Gemini wants one whole call, so each
  // call's fragments are held until its `tool_end`.
  const pending = new Map<number, { name: string; args: string }>();
  for await (const event of events) {
    switch (event.type) {
      case "text":
        yield chunk({ content: { role: "model", parts: [{ text: event.text }] }, index: 0 });
        break;
      case "reasoning":
        yield chunk({ content: { role: "model", parts: [{ text: event.text, thought: true }] }, index: 0 });
        break;
      case "tool_start":
        sawTool = true;
        pending.set(event.index, { name: event.name, args: "" });
        break;
      case "tool_args": {
        const call = pending.get(event.index);
        if (call) call.args += event.delta;
        break;
      }
      case "tool_end": {
        const call = pending.get(event.index);
        if (!call) break;
        pending.delete(event.index);
        yield chunk({ content: { role: "model", parts: [{ functionCall: { name: call.name, args: safeJson(call.args) } }] }, index: 0 });
        break;
      }
      case "usage":
        yield chunk(
          { content: { role: "model", parts: [] }, index: 0 },
          {
            promptTokenCount: event.usage.input ?? 0,
            candidatesTokenCount: event.usage.output ?? 0,
            totalTokenCount: (event.usage.input ?? 0) + (event.usage.output ?? 0),
            cachedContentTokenCount: event.usage.cacheRead ?? 0,
            thoughtsTokenCount: event.usage.reasoning ?? 0,
          },
        );
        break;
      case "finish":
        yield chunk({
          content: { role: "model", parts: [] },
          finishReason: sawTool ? "STOP" : event.finish === "length" ? "MAX_TOKENS" : event.finish === "content_filter" ? "SAFETY" : "STOP",
          index: 0,
        });
        break;
      case "error":
        yield encoder.encode(`data: ${JSON.stringify({ error: { code: 500, message: event.message, status: "INTERNAL" } })}\n\n`);
        break;
      default:
        break;
    }
  }
}

/** Gemini marks a thought as `"thought": true` (a boolean) or, in some code paths, the word. */
function isThought(part: Json): boolean {
  const thought = part.thought;
  return thought === true || thought === "true";
}

function geminiFinish(raw: string | undefined, hadTools: boolean): IrResponse["finish"] {
  switch (raw) {
    case "STOP":
      return hadTools ? "tool_calls" : "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
      return "content_filter";
    case "MALFORMED_FUNCTION_CALL":
      return "other";
    default:
      return hadTools ? "tool_calls" : "stop";
  }
}

function geminiWord(ir: IrResponse): string {
  if (ir.finish === "length") return "MAX_TOKENS";
  if (ir.finish === "content_filter") return "SAFETY";
  return "STOP";
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export type { IrUsage };
