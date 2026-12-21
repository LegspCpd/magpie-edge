/**
 * Traces to an OpenTelemetry collector, for Langfuse or any OTLP endpoint.
 *
 * magpie's `otlp` package exports each request's trace and metrics from the
 * gateway's observer point. A deployment does the same with one document per
 * request: `record()` hands the row here, and a span goes to
 * `${OTEL_EXPORTER_OTLP_ENDPOINT}/v1/traces` as OTLP/JSON. It is best effort and
 * never on the request's critical path — a collector that is down must not fail
 * a turn.
 */
import type { Env, UsageRecord } from "./types.js";

/** The endpoint's base, from the settings or the environment. */
export function exporterOf(env: Env, settings: Record<string, unknown>): string {
  const fromSettings = typeof settings["otelEndpoint"] === "string" ? settings["otelEndpoint"] : "";
  const fromEnv = env.vars["OTEL_EXPORTER_OTLP_ENDPOINT"] ?? "";
  return (fromSettings || fromEnv).replace(/\/+$/, "");
}

/** One span for one request, as OTLP/JSON. */
export function spanOf(row: UsageRecord): Record<string, unknown> {
  const start = row.at * 1_000_000;
  const end = (row.at + Math.max(1, row.millis)) * 1_000_000;
  const attributes = [
    { key: "gen_ai.system", value: { stringValue: row.provider } },
    { key: "gen_ai.request.model", value: { stringValue: row.model } },
    { key: "gen_ai.response.status", value: { intValue: String(row.status) } },
    { key: "gen_ai.usage.input_tokens", value: { intValue: String(row.inTokens ?? 0) } },
    { key: "gen_ai.usage.output_tokens", value: { intValue: String(row.outTokens ?? 0) } },
    { key: "magpie.agent", value: { stringValue: row.agent || "" } },
  ];
  return {
    traceId: traceIdOf(row.id),
    spanId: spanIdOf(row.id),
    name: `chat ${row.provider}/${row.model}`,
    kind: 3, // SPAN_KIND_CLIENT
    startTimeUnixNano: String(start),
    endTimeUnixNano: String(end),
    attributes,
    status: row.status >= 400 ? { code: 2, message: String(row.status) } : { code: 1 },
  };
}

/** Sends one span; a failure is swallowed on purpose. */
export async function exportSpan(env: Env, endpoint: string, row: UsageRecord, service = "magpie"): Promise<void> {
  if (!endpoint) return;
  const body = {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: service } }] },
        scopeSpans: [{ scope: { name: "magpie.gateway", version: "1" }, spans: [spanOf(row)] }],
      },
    ],
  };
  try {
    await env.upstream(`${endpoint}/v1/traces`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // A collector that is down is not the turn's problem.
  }
}

/** A 16-byte hex trace id from a row's id: stable for the same request. */
export function traceIdOf(id: string): string {
  return hash36(id, 32);
}

/** An 8-byte hex span id. */
export function spanIdOf(id: string): string {
  return hash36(`${id}:span`, 16);
}

function hash36(seed: string, length: number): string {
  let out = "";
  let hash = 0x811c9dc5;
  for (let round = 0; out.length < length; round += 1) {
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i) + round;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    out += hash.toString(16).padStart(8, "0");
  }
  return out.slice(0, length);
}
