/**
 * Model references: what an agent writes in `model`, and what it means.
 *
 * `provider/model`  one provider's model          (deepseek/deepseek-v4-pro)
 * `group/<id>`      a routing group               (group/opus-anywhere)
 * `<model>`         the first provider that lists it, or the only one
 *
 * The Go gateway resolves the same three shapes in `provider.CanonicalRef`
 * and `gateway`'s model handling; bare ids also fall back to a provider's
 * `models` entry that names them.
 */
import type { Group, Provider } from "./types.js";

export interface ResolvedModel {
  /** The ref as the agent wrote it, for the trace and the reply's `model`. */
  asked: string;
  /** Why a bare id could not be resolved, when it could not. */
  error?: string;
  /** The provider/model pairs the request may go to, in order. */
  targets: Target[];
  group?: Group;
}

export interface Target {
  provider: Provider;
  model: string;
}

const GROUP_PREFIX = "group/";

/** `claude-opus-4-9[1m]` is `claude-opus-4-9` with a 1M window asked for. */
export function canonicalRef(ref: string): string {
  return ref.trim().replace(/\[1m\]$/i, "");
}

export function resolveModel(ref: string, providers: Provider[], groups: Group[]): ResolvedModel {
  const asked = ref;
  const clean = canonicalRef(ref);
  if (clean.length === 0) return { asked, error: "the request names no model", targets: [] };

  if (clean.startsWith(GROUP_PREFIX)) {
    const group = groups.find((g) => g.id === canonicalRef(clean.slice(GROUP_PREFIX.length)));
    if (!group) return { asked, error: `no routing group is named ${clean}`, targets: [] };
    const targets: Target[] = [];
    for (const member of group.members) {
      if (member.startsWith(GROUP_PREFIX)) {
        const nested = resolveModel(member, providers, groups);
        targets.push(...nested.targets);
        continue;
      }
      const hit = providerModel(member, providers);
      if (hit) targets.push(hit);
    }
    if (targets.length === 0) return { asked, error: `group ${group.id} has no provider that serves its members now`, targets: [], group };
    return { asked, targets, group };
  }

  const hit = providerModel(clean, providers);
  if (hit) return { asked, targets: [hit] };

  // A bare id: every enabled provider that lists it, in configuration order.
  const matches: Target[] = [];
  for (const provider of providers) {
    if (!provider.enabled) continue;
    if (provider.models.some((model) => model.id === clean)) matches.push({ provider, model: clean });
  }
  if (matches.length > 0) return { asked, targets: matches };

  const known = providers
    .filter((p) => p.enabled)
    .slice(0, 5)
    .map((p) => `${p.id}/${p.models[0]?.id ?? "<model>"}`)
    .join(", ");
  return {
    asked,
    error: `no provider serves ${clean}; try one of ${known} (GET /v1/models lists them)`,
    targets: [],
  };
}

function providerModel(ref: string, providers: Provider[]): Target | undefined {
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  const id = ref.slice(0, slash);
  const model = ref.slice(slash + 1);
  const provider = providers.find((p) => p.id === id);
  if (!provider || !provider.enabled) return undefined;
  return { provider, model };
}

/** `provider/model` for a target, as `GET /v1/models` lists it. */
export function targetRef(target: Target): string {
  return `${target.provider.id}/${target.model}`;
}

/** The protocol a model is asked on: its own, its provider's default, or the provider's only base. */
export function protocolFor(target: Target): keyof Provider["base"] {
  const spec = target.provider.models.find((model) => model.id === target.model);
  if (spec?.api) return spec.api;
  if (target.provider.base[target.provider.api]) return target.provider.api;
  const only = Object.keys(target.provider.base)[0];
  return (only as keyof Provider["base"]) ?? target.provider.api;
}
