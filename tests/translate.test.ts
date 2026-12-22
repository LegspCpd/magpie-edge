/**
 * The representation's readers and writers, one pair per protocol.
 *
 * A wrong translation is a wrong answer to the user, so each of these checks
 * the fields Claude Code, Codex and Gemini CLI actually send, not a sample
 * that only looks like them.
 */
import { describe, expect, it } from "vitest";
import { buildAnthropicRequest, parseAnthropicRequest, parseAnthropicResponse } from "../cloud-functions/lib/anthropic.js";
import { buildChatRequest, buildChatResponse, parseChatRequest, parseChatResponse, readChatStream } from "../cloud-functions/lib/chat.js";
import { buildGeminiRequest, buildGeminiResponse, parseGeminiResponse } from "../cloud-functions/lib/gemini.js";
import { buildResponsesRequest, parseResponsesRequest } from "../cloud-functions/lib/responses.js";
import { finishWord } from "../cloud-functions/lib/ir.js";

describe("requests", () => {
  it("reads Claude Code's Messages body", () => {
    const ir = parseChatRequest({
      model: "openai/gpt-5.2",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: [{ type: "text", text: "hi" }] },
        { role: "assistant", content: "let me look", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"p":"a"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "file body" },
      ],
      tools: [{ type: "function", function: { name: "read", description: "read a file", parameters: { type: "object" } } }],
      max_tokens: 512,
      stream: true,
    });

    expect(ir.system).toEqual(["sys"]);
    expect(ir.messages[0]?.parts[0]).toEqual({ type: "text", text: "hi" });
    expect(ir.messages[1]?.parts.some((p) => p.type === "tool_call")).toBe(true);
    expect(ir.messages[2]?.parts[0]).toMatchObject({ type: "tool_result", toolCallId: "c1" });
    expect(ir.tools[0]?.name).toBe("read");
    expect(ir.stream).toBe(true);
  });

  it("writes Anthropic's request with its tool_result in a user turn", () => {
    const ir = parseChatRequest({
      model: "m",
      messages: [
        { role: "user", content: "hi" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "c1", content: "body" },
      ],
      max_tokens: 10,
    });
    const body = buildAnthropicRequest(ir, "claude-opus-4-9") as Record<string, any>;
    expect(body.messages[1].content[0]).toMatchObject({ type: "tool_use", id: "c1", name: "read" });
    expect(body.messages[2]).toMatchObject({ role: "user" });
    expect(body.messages[2].content[0]).toMatchObject({ type: "tool_result", tool_use_id: "c1" });
  });

  it("reads a Responses body's function calls and outputs", () => {
    const ir = parseResponsesRequest({
      model: "deepseek/deepseek-v4-pro",
      instructions: "be brief",
      input: [
        { role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "function_call", call_id: "c9", name: "read", arguments: "{}" },
        { type: "function_call_output", call_id: "c9", output: "body" },
      ],
      tools: [{ type: "function", name: "read", parameters: { type: "object" } }],
      max_output_tokens: 100,
    });
    expect(ir.system).toEqual(["be brief"]);
    expect(ir.messages[1]?.parts[0]).toMatchObject({ type: "tool_call", id: "c9" });
    expect(ir.messages[2]?.parts[0]).toMatchObject({ type: "tool_result", toolCallId: "c9" });
    expect(buildResponsesRequest(ir, "m") as Record<string, any>).toMatchObject({ model: "m", instructions: "be brief" });
  });

  it("writes Gemini's request with functionDeclarations", () => {
    const ir = parseChatRequest({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "read", parameters: { type: "object" } } }],
    });
    const body = buildGeminiRequest(ir, "gemini-3-pro") as Record<string, any>;
    expect(body.contents[0]).toMatchObject({ role: "user" });
    expect(body.tools[0].functionDeclarations[0].name).toBe("read");
  });
});

describe("replies", () => {
  it("turns Chat's tool call into Anthropic's tool_use", () => {
    const ir = parseChatResponse({
      id: "c1",
      choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", function: { name: "read", arguments: '{"p":"a"}' } }] }, finish_reason: "tool_calls" }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
    expect(ir.finish).toBe("tool_calls");
    expect(ir.toolCalls[0]).toMatchObject({ id: "t1", name: "read" });
  });

  it("keeps token counts apart, cache read beside them", () => {
    const ir = parseResponsesResponseSafe({
      id: "r",
      status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
      usage: { input_tokens: 30, output_tokens: 5, input_tokens_details: { cached_tokens: 20 }, output_tokens_details: { reasoning_tokens: 2 } },
    });
    expect(ir.usage).toMatchObject({ input: 30, output: 5, cacheRead: 20, reasoning: 2 });
  });

  it("reads Gemini's candidate, thought parts kept as reasoning", () => {
    const ir = parseGeminiResponse({
      candidates: [
        {
          content: { role: "model", parts: [{ text: "thinking", thought: true }, { text: "answer" }] },
          finishReason: "STOP",
        },
      ],
      usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 2, thoughtsTokenCount: 3 },
    });
    expect(ir.reasoning).toBe("thinking");
    expect(ir.text).toBe("answer");
    expect(ir.usage.reasoning).toBe(3);
  });

  it("spells each protocol's finish its own way", () => {
    expect(finishWord("anthropic", "tool_calls", true)).toBe("tool_use");
    expect(finishWord("chat", "length", false)).toBe("length");
    expect(finishWord("gemini", "content_filter", false)).toBe("SAFETY");
    expect(finishWord("responses", "length", false)).toBe("incomplete");
  });

  it("builds a Chat reply from an Anthropic response", () => {
    const ir = parseAnthropicResponse({
      id: "msg_1",
      model: "claude-opus-4-9",
      content: [{ type: "text", text: "hello" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 9, output_tokens: 2 },
    });
    const body = buildChatResponse(ir, "claude-opus-4-9") as Record<string, any>;
    expect(body.choices[0].finish_reason).toBe("stop");
    expect(body.usage.prompt_tokens).toBe(9);
  });

  it("builds a Gemini reply from an Anthropic response", () => {
    const ir = parseAnthropicResponse({
      content: [{ type: "text", text: "hello" }],
      stop_reason: "max_tokens",
      usage: { input_tokens: 1, output_tokens: 2 },
    });
    const body = buildGeminiResponse(ir, "gemini-3-pro") as Record<string, any>;
    expect(body.candidates[0].finishReason).toBe("MAX_TOKENS");
    expect(body.candidates[0].content.parts[0].text).toBe("hello");
  });
});

// Kept beside the test so the import list stays one screen long.
import { parseResponsesResponse } from "../cloud-functions/lib/responses.js";
function parseResponsesResponseSafe(body: unknown) {
  return parseResponsesResponse(body);
}

describe("a stream that gives every tool call index 0", () => {
  it("keeps two calls apart when their ids differ", async () => {
    const frames = [
      { id: "s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "read", arguments: '{"p":' } }] } }] },
      { id: "s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_a", function: { arguments: '"a.ts"}' } }] } }] },
      { id: "s", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_b", function: { name: "read", arguments: '{"p":"b.ts"}' } }] } }] },
      { id: "s", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ];
    const events = (async function* () {
      for (const frame of frames) yield { data: JSON.stringify(frame) };
      yield { data: "[DONE]" };
    })();
    const started: string[] = [];
    const args = new Map<number, string>();
    for await (const event of readChatStream(events, "m")) {
      if (event.type === "tool_start") started.push(event.id);
      if (event.type === "tool_args") args.set(event.index, (args.get(event.index) ?? "") + event.delta);
    }
    expect(started).toEqual(["call_a", "call_b"]);
    expect(args.get(0)).toBe('{"p":"a.ts"}');
    expect(args.get(1)).toBe('{"p":"b.ts"}');
  });
});

describe("a reply asked for fewer tokens than the API allows", () => {
  it("asks for the least it takes", () => {
    const body = buildResponsesRequest({ model: "m", messages: [], system: [], tools: [], stop: [], stream: false, maxTokens: 1 } as never, "m") as Record<string, unknown>;
    expect(body["max_output_tokens"]).toBe(16);
  });
});

describe("a tool that hands back a picture", () => {
  it("sends it in a user message rather than flattening it to text", () => {
    const ir = {
      model: "m",
      system: [],
      messages: [
        { role: "assistant", parts: [{ type: "tool_call", id: "t1", name: "shot", arguments: "{}" }] },
        {
          role: "user",
          parts: [
            {
              type: "tool_result",
              toolCallId: "t1",
              parts: [
                { type: "text", text: "here it is" },
                { type: "image", mediaType: "image/png", data: "AAAA" },
              ],
            },
          ],
        },
      ],
      tools: [],
      stop: [],
      stream: false,
    } as never;
    const body = buildChatRequest(ir, "m") as { messages: Record<string, unknown>[] };
    const tool = body.messages.find((message) => message["role"] === "tool");
    expect(tool?.["content"]).toBe("here it is");
    const after = body.messages.at(-1)!;
    expect(after["role"]).toBe("user");
    expect(JSON.stringify(after)).toContain("data:image/png;base64,AAAA");
  });
});

describe("a tool result that carries a picture or a file", () => {
  it("keeps both, rather than dropping them", () => {
    const ir = parseAnthropicRequest({
      model: "m",
      max_tokens: 16,
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "shot", input: {} }] },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [
                { type: "text", text: "here" },
                { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
                { type: "document", title: "report.pdf", source: { type: "base64", media_type: "application/pdf", data: "BBBB" } },
              ],
            },
          ],
        },
      ],
    } as never);
    const result = ir.messages.flatMap((message) => message.parts).find((part) => part.type === "tool_result");
    const kinds = result?.type === "tool_result" ? result.parts.map((part) => part.type) : [];
    expect(kinds).toEqual(["text", "image", "text"]);
  });
});

describe("a model whose own id carries a slash", () => {
  it("is matched whole, not read as provider/model", async () => {
    const { resolveModel } = await import("../cloud-functions/lib/model.js");
    const providers = [
      { id: "kimi", name: "Kimi", base: { chat: "https://k.example/v1" }, api: "chat", models: [{ id: "kimi-k3" }], enabled: true },
      { id: "qwen", name: "Qwen", base: { chat: "https://q.example/v1" }, api: "chat", models: [{ id: "kimi/kimi-k3.1-pro" }], enabled: true },
    ] as never[];
    const resolved = resolveModel("kimi/kimi-k3.1-pro", providers, []);
    expect(resolved.targets.map((target) => `${target.provider.id}|${target.model}`)).toEqual(["qwen|kimi/kimi-k3.1-pro"]);
  });
});
