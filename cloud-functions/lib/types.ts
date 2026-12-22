/**
 * What magpie knows how to speak, on both sides of the proxy.
 *
 * `chat`      OpenAI Chat Completions        (`POST /v1/chat/completions`)
 * `responses` OpenAI Responses               (`POST /v1/responses`)
 * `anthropic` Anthropic Messages             (`POST /v1/messages`)
 * `gemini`    Google generateContent         (`POST /v1beta/models/<m>:streamGenerateContent`)
 *
 * The Go gateway keeps the same four names (`internal/provider/provider.go`
 * `Protocol`), and prefers them in this order when it has to translate.
 */
export type Protocol = "chat" | "responses" | "anthropic" | "gemini";

export const PROTOCOLS: readonly Protocol[] = ["chat", "responses", "anthropic", "gemini"];

/** How a provider's key travels in a request. */
export type AuthStyle =
  | "bearer" // Authorization: Bearer <key>
  | "x-api-key" // x-api-key: <key> (Anthropic)
  | "x-goog-api-key" // x-goog-api-key: <key> (Gemini)
  | "none"; // a local server that takes no key

/** One model a provider lists. */
export interface ModelSpec {
  id: string;
  /** Display name; agents that show names use it. */
  name?: string;
  /** Which wire API the model is asked on; the provider's default otherwise. */
  api?: Protocol;
  /** Reasoning levels the model accepts, lowest first. */
  efforts?: string[];
  /** The operator's own rate, USD per million tokens, over the built-in table. */
  price?: { input: number; output: number; cacheRead?: number };
  contextWindow?: number;
  /** The most tokens a reply may ask for, when the vendor publishes it. */
  maxOutput?: number;
  /**
   * The vendor's own `owned_by` for it, when its list named one: a client that
   * addresses models as `owned_by/id` reads this back (upstream #10180).
   */
  ownedBy?: string;
}

/** A configured vendor the gateway can reach. */
export interface Provider {
  id: string;
  name: string;
  /** Base URL per protocol, absolute, no trailing slash. */
  base: Partial<Record<Protocol, string>>;
  /** Protocol used when a model names none. */
  api: Protocol;
  key?: string;
  /**
   * The keys this provider may be asked on. `key` is the first of them, kept
   * so a provider with one key reads as it always did; the gateway rotates
   * over them and rests one that answered 401/429 instead of resting the
   * whole provider.
   */
  keys?: ProviderKey[];
  auth?: AuthStyle;
  /** Extra headers sent upstream, after the auth ones. */
  headers?: Record<string, string>;
  /**
   * A relay that only answers streams (upstream's StreamOnly, #10980): the
   * gateway opens one even for a client that asked for a whole reply, and
   * assembles the answer from it.
   */
  streamOnly?: boolean;
  models: ModelSpec[];
  enabled: boolean;
  /** Rest until this epoch-ms when the whole provider answered "out of credit". */
  restingUntil?: number;
}

/** One key of a provider, with the name the page draws. */
export interface ProviderKey {
  id: string;
  key: string;
  name?: string;
}

/** A routing group: several provider/model pairs an agent picks as one. */
export interface Group {
  id: string;
  name?: string;
  members: string[]; // "provider/model", or "group/<id>"
  /** How members are ordered per request. */
  routing: RoutingMode;
  /** How long a conversation stays on the member that answered it. */
  stays: "auto" | "session" | "turn" | "off";
  /** A member the user pinned by hand; empty for the group's own routing. */
  pick?: string;
}

export type RoutingMode =
  | "order"
  | "rotate"
  | "usage"
  | "weight"
  | "smart"
  | "cheap"
  | "fast";

export const ROUTING_MODES: readonly RoutingMode[] = [
  "order",
  "rotate",
  "usage",
  "weight",
  "smart",
  "cheap",
  "fast",
];

/** A gateway key an agent presents, mirroring magpie's `magpie-<agent>` tokens. */
export interface GatewayKey {
  id: string;
  /** The token itself, as the agent sends it. */
  token: string;
  name?: string;
  enabled: boolean;
  /** Agent id the key names ("claude", "codex", …), for tracing and rules. */
  agent?: string;
  /** Model refs this key may use; empty means every model. */
  models?: string[];
  /** Requests per minute; 0 means unlimited. */
  maxRpm?: number;
  /** This key may write providers, groups, keys and settings. */
  admin?: boolean;
  /** What it may use in a window, from `lib/budget.ts`. */
  budget?: { tokens?: number; cost?: number; windowMs?: number };
  /** When an issued key stops working (epoch ms); absent for one that never expires. */
  expiresAt?: number;
  /** Total requests allowed; 0 means unlimited. */
  maxRequests?: number;
  used?: number;
  createdAt?: number;
}

/** Which provider a rest belongs to and why, mirrored from `routing.go`. */
export type FailureKind =
  | "rate_limit"
  | "quota"
  | "credit"
  | "forbidden"
  | "overload"
  | "auth"
  | "model_not_found"
  | "bad_request"
  | "server_error"
  | "network"
  | "timeout";

export interface Rest {
  key: string; // "provider:keyId"
  until: number; // epoch ms
  kind: FailureKind;
  why: string;
}

/** One attempt of one request: what the Routing page shows. */
export interface Attempt {
  provider: string;
  model: string;
  status: number;
  error?: string;
  millis: number;
  keyId?: string;
}

/** The usage ledger's row. */
export interface UsageRecord {
  id: string;
  at: number;
  agent: string;
  provider: string;
  model: string;
  status: number;
  millis: number;
  inTokens: number;
  outTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  /** The provider key the turn went out on. */
  keyId?: string;
  /** The gateway key that asked, which a budget is held against. */
  callerKeyId?: string;
  attempts: Attempt[];
  /** The conversation the agent said this turn belongs to, when it said one. */
  session?: string;
}

/** Everything the function needs from the platform. */
export interface Env {
  /** Gateway keys an agent may present; a comma-separated list in `MAGPIE_KEYS`. */
  readonly vars: Record<string, string | undefined>;
  /** Blob store for providers, groups, keys and usage, plus per-key state. */
  readonly store: Store;
  /** `fetch` to the vendors, injectable for tests. */
  readonly upstream: typeof fetch;
  /**
   * Work the platform lets finish after the reply is sent (EdgeOne's
   * `context.waitUntil`). A span goes here when it is given: a function that
   * returns before its fetch settles may have the fetch dropped.
   */
  readonly waitUntil?: (promise: Promise<unknown>) => void;
  readonly now: () => number;
}

/** JSON-document storage: providers.json, groups.json, keys.json and the ledger. */
export interface Store {
  /** False for a fallback that lives only in this instance: its writes are refused. */
  readonly persistent?: boolean;
  get(name: string): Promise<unknown | undefined>;
  put(name: string, value: unknown): Promise<void>;
  /** Append-only rows, newest last. */
  append(name: string, rows: unknown[]): Promise<void>;
  /** The newest `limit` rows, newest first. */
  tail(name: string, limit: number): Promise<unknown[]>;
  /**
   * Every key under a prefix. The ledger and the sessions group their rows this
   * way: an index document would be a read-modify-write that two requests
   * finishing together can lose.
   */
  list(prefix: string): Promise<string[]>;
}
