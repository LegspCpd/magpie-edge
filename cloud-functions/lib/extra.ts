/**
 * The endpoints beside chat: embeddings and speech.
 *
 * The original serves `/v1/embeddings` and `/v1/audio/speech` by handing the
 * vendor's own answer back — the shapes are the vendor's, and a gateway that
 * re-encoded a vector or an audio stream would only be in the way. A
 * deployment does the same: the body goes to the provider's own origin with
 * the provider's own key, and what comes back is the vendor's.
 */
import { errorResponse } from "./http.js";
import type { Env, Protocol, Provider } from "./types.js";
import type { Target } from "./model.js";
import { upstreamURL } from "./gateway.js";

/** The sub-path an extra endpoint lives at, under the provider's base. */
const PATH_OF: Record<string, string> = {
  embeddings: "/embeddings",
  speech: "/audio/speech",
  transcriptions: "/audio/transcriptions",
  images: "/images/generations",
  rerank: "/rerank",
};

export type ExtraEndpoint = "embeddings" | "speech" | "transcriptions" | "images" | "rerank";

export interface ExtraRequest {
  req: Request;
  env: Env;
  target: Target;
  endpoint: ExtraEndpoint;
}

/** One extra endpoint, answered by the vendor it is routed to. */
export async function extraRoute({ req, env, target, endpoint }: ExtraRequest): Promise<Response> {
  const protocol: Protocol = target.provider.api;
  const base = upstreamURL(target, protocol);
  if (!base) return errorResponse("chat", 502, `provider ${target.provider.id} has no base URL for ${protocol}`);
  const url = base.replace(/\/(?:chat\/completions|responses|v1\/messages)$/, "") + (PATH_OF[endpoint] ?? "");
  const headers = new Headers({ "content-type": req.headers.get("content-type") ?? "application/json" });
  const key = target.provider.key;
  const auth = target.provider.auth ?? "bearer";
  if (key) {
    if (auth === "bearer") headers.set("authorization", `Bearer ${key}`);
    else if (auth === "x-api-key") headers.set("x-api-key", key);
    else if (auth === "x-goog-api-key") headers.set("x-goog-api-key", key);
  }
  for (const [name, value] of Object.entries(target.provider.headers ?? {})) headers.set(name, value);
  headers.set("user-agent", req.headers.get("user-agent") ?? "magpie-edge");
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer();
  let answer: Response;
  try {
    answer = await env.upstream(url, { method: req.method, headers, body: body as unknown as BodyInit, signal: AbortSignal.timeout(120_000) });
  } catch (e) {
    return errorResponse("chat", 502, `${target.provider.id}: ${(e as Error).message}`);
  }
  // The vendor's own answer, its own content type and its own status: a vector
  // or an audio stream is not ours to rewrite.
  return new Response(answer.body, {
    status: answer.status,
    headers: {
      "content-type": answer.headers.get("content-type") ?? "application/json",
      "cache-control": "no-store",
      "x-magpie-provider": target.provider.id,
      "x-magpie-model": target.model,
    },
  });
}

/** The provider a model ref names, for an endpoint that takes no chat turn. */
export function targetFor(ref: string, providers: Provider[]): Target | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  const provider = providers.find((entry) => entry.id === ref.slice(0, slash) && entry.enabled);
  if (!provider) return undefined;
  return { provider, model: ref.slice(slash + 1) };
}
