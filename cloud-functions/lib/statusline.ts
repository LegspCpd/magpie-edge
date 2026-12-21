/**
 * The status line Claude Code draws under its prompt.
 *
 * magpie's `statusline` command answers what the agent is on right now — the
 * model serving this session, the key it is using, what the last turn cost —
 * from the gateway's own memory. Here it comes from the ledger, and the answer
 * is the one line a status line wants.
 *
 * `GET /statusline?session=…` (or `POST`, which is what Claude Code sends) is
 * readable with any gateway key: it belongs to the agent that asks.
 */
import { json, readJson } from "./http.js";
import type { UsageRecord } from "./types.js";

export interface StatusInput {
  session: string;
  agent: string;
  rows: UsageRecord[];
}

/** The line: `provider/model · agent · tokens · status` for the last turn. */
export function statusLine(input: StatusInput, empty = "magpie · no turn yet"): string {
  const mine = input.session ? input.rows.filter((row) => row.session === input.session) : input.rows;
  const last = mine.sort((a, b) => b.at - a.at)[0];
  if (!last) return empty;
  const parts = [`${last.provider}/${last.model}`];
  const agent = input.agent || last.agent;
  if (agent) parts.push(agent);
  const tokens = (last.inTokens ?? 0) + (last.outTokens ?? 0);
  if (tokens > 0) parts.push(`${tokens} tok`);
  if (last.status >= 400) parts.push(`${last.status}`);
  parts.push(`${Math.max(1, Math.round(last.millis))} ms`);
  return parts.join(" · ");
}

/** `GET`/`POST /statusline`: the line, in text or in JSON. */
export async function statuslineRoute(
  req: Request,
  url: URL,
  recent: (limit: number) => Promise<UsageRecord[]>,
): Promise<Response> {
  let session = url.searchParams.get("session") ?? url.searchParams.get("session_id") ?? "";
  let agent = url.searchParams.get("agent") ?? "";
  if (req.method === "POST") {
    const body = await readJson(req).catch(() => undefined);
    if (body && body.ok) {
      const input = body.value as Record<string, unknown>;
      const read = (key: string): string => (typeof input[key] === "string" ? (input[key] as string) : "");
      session = read("session_id") || read("sessionId") || read("session") || session;
      agent = read("agent") || agent;
    }
  }
  const line = statusLine({ session, agent, rows: await recent(200) });
  if (url.searchParams.get("format") === "json") {
    return json({ line, session, agent });
  }
  return new Response(`${line}\n`, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}
