/**
 * What a client asks about the session it is in: which model answered its last
 * turn, and what that turn's route looked like.
 *
 * The original keeps this in the gateway's own memory (`/v1/magpie/route`,
 * `/v1/magpie/trace`, `statusline`). Here the ledger already holds the answer:
 * the last row of a session is its route, and its attempts are the trace.
 */
import { json } from "./http.js";
import type { UsageRecord } from "./types.js";

export interface SessionReads {
  recent(limit: number): Promise<UsageRecord[]>;
}

/** `GET /v1/magpie/route?session=…`: the model that answered the session's last turn. */
export async function routeOf(url: URL, reads: SessionReads): Promise<Response> {
  const session = url.searchParams.get("session") ?? url.searchParams.get("session_id") ?? "";
  const rows = await reads.recent(500);
  const mine = session ? rows.filter((row) => row.session === session) : rows.slice(0, 1);
  const last = mine.sort((a, b) => b.at - a.at)[0];
  if (!last) return json({ session, model: "", provider: "", why: session ? "that session has no turns here" : "no request yet" }, 200);
  return json({
    session: last.session ?? "",
    model: `${last.provider}/${last.model}`,
    provider: last.provider,
    status: last.status,
    at: last.at,
    // What the client's status line wants to say.
    agent: last.agent,
    millis: last.millis,
  });
}

/** `GET /v1/magpie/trace?id=…`: one call's attempts, as the Routing page draws them. */
export async function traceOf(url: URL, reads: SessionReads): Promise<Response> {
  const id = url.searchParams.get("id") ?? "";
  const rows = await reads.recent(500);
  const row = id ? rows.find((entry) => entry.id === id) : rows[0];
  if (!row) return json({ trace: null, why: id ? `no call ${id} here` : "no request yet" }, 200);
  return json({
    trace: {
      id: row.id,
      at: row.at,
      agent: row.agent,
      session: row.session ?? "",
      status: row.status,
      millis: row.millis,
      tokens: { in: row.inTokens ?? 0, out: row.outTokens ?? 0, cacheRead: row.cacheReadTokens ?? 0 },
      attempts: row.attempts ?? [],
    },
  });
}
