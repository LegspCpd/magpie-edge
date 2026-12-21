/**
 * The shape every protocol is translated through.
 *
 * The Go gateway translates pairwise (`forwardTranslated` in
 * `internal/gateway/gateway.go` plus a builder per protocol). Here every
 * protocol has a reader and a writer around this one representation, so a
 * new protocol costs a reader and a writer rather than a pair with each of
 * the others.
 */
import type { Protocol } from "./types.js";

export interface IrText {
  type: "text";
  text: string;
}

export interface IrImage {
  type: "image";
  mediaType: string;
  /** Base64 payload, or a URL the vendor fetches itself. */
  data?: string;
  url?: string;
}

export interface IrToolCall {
  type: "tool_call";
  id: string;
  name: string;
  /** The arguments as the JSON text the model produced. */
  arguments: string;
}

export interface IrToolResult {
  type: "tool_result";
  toolCallId: string;
  parts: IrContentPart[];
  isError?: boolean;
}

export interface IrReasoning {
  type: "reasoning";
  text: string;
  /** A vendor's signature for it (Gemini's thought signature), kept so a later turn can return it. */
  signature?: string;
}

export type IrContentPart = IrText | IrImage;
export type IrPart = IrContentPart | IrToolCall | IrToolResult | IrReasoning;

export interface IrMessage {
  role: "user" | "assistant";
  parts: IrPart[];
}

export interface IrTool {
  name: string;
  description?: string;
  /** JSON Schema. */
  parameters: unknown;
}

export type IrToolChoice =
  | { mode: "auto" }
  | { mode: "none" }
  | { mode: "required" }
  | { mode: "tool"; name: string };

export interface IrRequest {
  model: string;
  /** System prompts in order; each protocol spells them its own way. */
  system: string[];
  messages: IrMessage[];
  tools: IrTool[];
  toolChoice?: IrToolChoice;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop: string[];
  stream: boolean;
  reasoningEffort?: string;
  /** Fields the client sent that this representation has no place for, kept per protocol. */
  raw?: Record<string, unknown>;
}

export interface IrUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  reasoning?: number;
}

export type IrFinish = "stop" | "length" | "tool_calls" | "content_filter" | "other";

export interface IrResponse {
  id: string;
  model: string;
  /** The answer's text, every text part joined. */
  text: string;
  reasoning: string;
  toolCalls: IrToolCall[];
  finish: IrFinish;
  /** The vendor's own word for the finish, for the trace. */
  rawFinish?: string;
  usage: IrUsage;
  /** A Gemini thought signature per tool call, by index. */
  signatures?: (string | undefined)[];
}

export type IrStreamEvent =
  | { type: "start"; id?: string; model?: string }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string; signature?: string }
  | { type: "tool_start"; index: number; id: string; name: string }
  | { type: "tool_args"; index: number; delta: string }
  | { type: "tool_end"; index: number }
  | { type: "usage"; usage: IrUsage }
  | { type: "finish"; finish: IrFinish; raw?: string }
  | { type: "error"; message: string }
  | { type: "ping" }
  | { type: "async_openai_chunk"; chunk: Record<string, unknown> };

/** Text of every text part, in order. */
export function textOf(parts: IrPart[]): string {
  let out = "";
  for (const part of parts) if (part.type === "text") out += part.text;
  return out;
}

export function emptyUsage(): IrUsage {
  return {};
}

export function addUsage(into: IrUsage, from: IrUsage | undefined): IrUsage {
  if (!from) return into;
  return {
    input: add(into.input, from.input),
    output: add(into.output, from.output),
    cacheRead: add(into.cacheRead, from.cacheRead),
    cacheWrite: add(into.cacheWrite, from.cacheWrite),
    reasoning: add(into.reasoning, from.reasoning),
  };
}

function add(a: number | undefined, b: number | undefined): number | undefined {
  if (b === undefined) return a;
  return (a ?? 0) + b;
}

/** Base64 of a data: URL, or the URL as it is; how both protocols carry an image. */
export function imageFromUrl(url: string): IrImage | undefined {
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(url);
  if (match) return { type: "image", mediaType: match[1], data: match[2] };
  if (/^https?:\/\//i.test(url)) return { type: "image", mediaType: "application/octet-stream", url };
  return undefined;
}

export function dataUrlOf(image: IrImage): string {
  if (image.data) return `data:${image.mediaType};base64,${image.data}`;
  return image.url ?? "";
}

/** Tools a protocol names by a nested object and one by a flat one. */
export function normaliseParameters(parameters: unknown): unknown {
  if (parameters && typeof parameters === "object") return parameters;
  return { type: "object", properties: {} };
}

/** A stop reason from a vendor word, with the protocol's own spelling kept for the trace. */
export function finishFrom(protocol: Protocol, raw: string | null | undefined): IrFinish {
  const word = (raw ?? "").toLowerCase();
  switch (protocol) {
    case "chat":
      if (word === "stop") return "stop";
      if (word === "length") return "length";
      if (word === "tool_calls" || word === "function_call") return "tool_calls";
      if (word === "content_filter") return "content_filter";
      return "other";
    case "anthropic":
      if (word === "end_turn" || word === "stop_sequence") return "stop";
      if (word === "max_tokens") return "length";
      if (word === "tool_use") return "tool_calls";
      if (word === "refusal") return "content_filter";
      return "other";
    case "responses":
      if (word === "completed") return "stop";
      if (word === "incomplete") return "length";
      if (word === "failed") return "other";
      return "other";
    case "gemini":
      if (word === "stop") return "stop";
      if (word === "max_tokens") return "length";
      if (word === "safety" || word === "recitation" || word === "blocklist") return "content_filter";
      return "other";
  }
}

/** The finish a client's protocol spells for ours. */
export function finishWord(protocol: Protocol, finish: IrFinish, hadTools: boolean): string {
  switch (protocol) {
    case "chat":
      if (finish === "tool_calls") return "tool_calls";
      if (finish === "length") return "length";
      if (finish === "content_filter") return "content_filter";
      return "stop";
    case "anthropic":
      if (finish === "tool_calls") return "tool_use";
      if (finish === "length") return "max_tokens";
      if (finish === "content_filter") return "refusal";
      return "end_turn";
    case "responses":
      return finish === "length" ? "incomplete" : "completed";
    case "gemini":
      if (finish === "tool_calls") return hadTools ? "STOP" : "STOP";
      if (finish === "length") return "MAX_TOKENS";
      if (finish === "content_filter") return "SAFETY";
      return "STOP";
  }
}
