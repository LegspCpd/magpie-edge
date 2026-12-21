/**
 * The Routing page's groups, in the shape `plugins/routing/client.js` reads.
 *
 * A group is drawn from `memberInfo` (a member resolved to its provider and
 * name), its routing mode, and the manual `pick` a member can carry. The page
 * derives some groups itself (`auto`), keeps rules and weights that this
 * deployment does not evaluate yet, and has whole screens — the community
 * gallery, imports, per-account passover — that belong to a machine.
 */
import { json, readJson } from "./http.js";
import { targetRef } from "./model.js";
import type { Group, Provider, RoutingMode, Store } from "./types.js";

export interface GroupPool {
  groups: Group[];
  providers: Provider[];
  /** The ledger's newest rows, so a cleared ledger is empty here too. */
  recent?: (limit: number) => Promise<{ at: number; provider: string; model: string; status: number; millis: number; agent: string; attempts?: unknown }[]>;
  /** The groups the store holds: the only ones a write may change. */
  storedGroups?: Group[];
}

/** One group as the page draws it. */
export function groupJSON(group: Group, providers: Provider[]): Record<string, unknown> {
  const memberInfo = group.members.map((member) => {
    const slash = member.indexOf("/");
    const providerID = slash > 0 ? member.slice(0, slash) : member;
    const model = slash > 0 ? member.slice(slash + 1) : "";
    const provider = providers.find((entry) => entry.id === providerID);
    return {
      id: member,
      name: model || member,
      provider: providerID,
      icon: providerID,
      off: provider ? !provider.enabled : true,
      account: "",
    };
  });
  return {
    id: group.id,
    name: group.name ?? group.id,
    members: group.members,
    memberInfo,
    routing: group.routing,
    // Derived by magpie from what several providers serve; nothing derives
    // them here, so every group is the user's own.
    auto: false,
    rules: [],
    weights: {},
    first: group.members[0] ?? "",
    pick: group.pick ?? "",
    disabled: false,
    hidden: false,
    off: false,
    classifier: "",
    // The form of a group's own turns that this deployment does not keep.
    kinds: [],
  };
}

export function groupsJSON(pool: GroupPool): Record<string, unknown> {
  return {
    groups: pool.groups.map((group) => groupJSON(group, pool.providers)),
    // The routings JS gateway plugins serve: none here.
    jsRoutings: [],
  };
}

export async function groupsListRoute(pool: GroupPool): Promise<Response> {
  return json(groupsJSON(pool));
}

const MACHINE_ONLY =
  "this screen belongs to a magpie running on a machine (it reads the agents, the accounts or another magpie's history), so this deployment does not serve it";

export async function groupAction(action: string, req: Request, store: Store, pool: GroupPool, isAdmin: boolean): Promise<Response> {
  switch (action) {
    case "delete":
    case "pick":
    case "arrange":
    case "save":
      if (!isAdmin) return json({ error: "only an admin token may change groups" }, 403);
      break;
    default:
      break;
  }

  const body = await readJson(req);
  if (!body.ok) return json({ error: body.message }, body.status);
  const input = body.value as Record<string, unknown>;
  const id = typeof input.id === "string" ? input.id : "";
  // A write changes the store's groups; the environment's are the operator's
  // variables and are only ever removed by a tombstone.
  const groups = [...(pool.storedGroups ?? [])];

  switch (action) {
    case "save": {
      const members = membersOf(input.members);
      if (!id || members.length === 0) return json({ error: "a group needs an id and members" }, 400);
      const existing = groups.find((group) => group.id === id);
      const saved: Group = {
        id,
        name: typeof input.name === "string" && input.name ? input.name : existing?.name,
        members,
        routing: modeOf(input.routing ?? existing?.routing),
        stays: staysOf(input.stays ?? existing?.stays),
        pick: existing?.pick,
      };
      // A group made under an id the operator deleted before is a new group:
      // the tombstone is cleared first, and a list that cannot be read refuses
      // the save rather than letting the group vanish on the next load.
      if (!(await rememberDeleted(store, id, true))) {
        return json({ error: "the list of removed groups could not be read, so nothing was saved: try again" }, 503);
      }
      const next = [...groups.filter((group) => group.id !== id), saved];
      await store.put("groups.json", next);
      return json(groupsJSON({ groups: next, providers: pool.providers }));
    }
    case "delete": {
      const next = groups.filter((group) => group.id !== id);
      const known = pool.groups.some((group) => group.id === id);
      if (!known) return json({ error: `no group ${id}` }, 404);
      // Recorded before the group is removed, so a refusal changes nothing.
      if (!(await rememberDeleted(store, id))) {
        return json({ error: "the list of removed groups could not be read, so nothing was deleted: try again" }, 503);
      }
      await store.put("groups.json", next);
      return json(groupsJSON({ groups: pool.groups.filter((group) => group.id !== id), providers: pool.providers }));
    }
    case "pick": {
      const group = groups.find((entry) => entry.id === id);
      if (!group) return json({ error: `no group ${id}` }, 404);
      const pick = typeof input.pick === "string" ? input.pick : "";
      group.pick = pick || undefined;
      // A manual pick is first in the order as well as pinned: the page draws
      // the pick as the group's `first`.
      if (pick && group.members.includes(pick)) {
        group.members = [pick, ...group.members.filter((member) => member !== pick)];
      }
      await store.put("groups.json", groups);
      return json(groupsJSON({ groups, providers: pool.providers }));
    }
    case "arrange": {
      const order = Array.isArray(input.order) ? input.order.filter((value): value is string => typeof value === "string") : [];
      const byID = new Map(groups.map((group) => [group.id, group]));
      const sorted: Group[] = [];
      for (const groupID of order) {
        const group = byID.get(groupID);
        if (group) {
          sorted.push(group);
          byID.delete(groupID);
        }
      }
      for (const group of groups) if (byID.has(group.id)) sorted.push(group);
      await store.put("groups.json", sorted);
      return json(groupsJSON({ groups: sorted, providers: pool.providers }));
    }
    case "preview": {
      // What the (saved) group would send a request to now, in order.
      const group = groups.find((entry) => entry.id === id);
      const members = group ? group.members : membersOf(input.members);
      const rows = members.map((member, index) => {
        const slash = member.indexOf("/");
        const providerID = slash > 0 ? member.slice(0, slash) : member;
        const provider = pool.providers.find((entry) => entry.id === providerID);
        return {
          id: member,
          name: slash > 0 ? member.slice(slash + 1) : member,
          provider: providerID,
          order: index + 1,
          off: provider ? !provider.enabled : true,
          why: provider ? "" : "no provider serves it now",
        };
      });
      return json({ rows, targets: rows.filter((row) => !row.off).map((row) => row.id) });
    }
    case "history": {
      // The route history of a group's members: the ledger's rows, newest first.
      const rows = await historyOf(store, pool.recent);
      return json({ rows: rows.filter((row) => typeof row.model === "string"), jsRoutings: [] });
    }
    case "found":
      return json({ groups: await foundGroups(pool.providers), jsRoutings: [] });
    case "import": {
      // A group pasted in, as the editor's Import does: the body holds the
      // group, and it is saved under its own id.
      if (!isAdmin) return json({ error: "only an admin token may import a group" }, 403);
      const incoming = (input.group ?? input) as Record<string, unknown>;
      const importID = typeof incoming.id === "string" ? incoming.id : "";
      const importMembers = membersOf(incoming.members);
      if (!importID || importMembers.length === 0) return json({ error: "an imported group needs an id and members" }, 400);
      if (!(await rememberDeleted(store, importID, true))) {
        return json({ error: "the list of removed groups could not be read, so nothing was imported: try again" }, 503);
      }
      const saved: Group = {
        id: importID,
        name: typeof incoming.name === "string" ? incoming.name : importID,
        members: importMembers,
        routing: modeOf(incoming.routing),
        stays: staysOf(incoming.stays),
      };
      const next = [...groups.filter((group) => group.id !== importID), saved];
      await store.put("groups.json", next);
      return json({ ...groupsJSON({ groups: [...pool.groups.filter((group) => group.id !== importID), saved], providers: pool.providers }), imported: saved.id });
    }
    case "like": {
      // A new group that starts as a copy of another one.
      if (!isAdmin) return json({ error: "only an admin token may copy a group" }, 403);
      const source = pool.groups.find((group) => group.id === id);
      if (!source) return json({ error: `no group ${id}` }, 404);
      const name = typeof input.name === "string" && input.name ? input.name : `${source.name ?? source.id} copy`;
      const copyID = `${source.id}-copy-${Math.random().toString(36).slice(2, 6)}`;
      const copy: Group = { ...source, id: copyID, name, pick: undefined };
      const next = [...groups, copy];
      await store.put("groups.json", next);
      return json(groupsJSON({ groups: [...pool.groups, copy], providers: pool.providers }));
    }
    case "defaults": {
      // The editor's own lists: the routings a group may be set to, and how
      // long a conversation stays on the member that answered it.
      return json({
        routings: [
          { id: "smart", name: "Smart" },
          { id: "order", name: "In order" },
          { id: "rotate", name: "In turn" },
          { id: "usage", name: "Least used first" },
          { id: "weight", name: "By weight" },
          { id: "cheap", name: "Cheapest first" },
          { id: "fast", name: "Speed first" },
        ],
        stays: [
          { id: "auto", name: "As long as the cache is worth it" },
          { id: "session", name: "The whole session" },
          { id: "turn", name: "This turn" },
          { id: "off", name: "Never" },
        ],
      });
    }
    case "first": {
      // Which member a group puts first now, by its own picking.
      const wanted = typeof input.id === "string" ? input.id : "";
      const group = pool.groups.find((entry) => entry.id === wanted);
      if (!group) return json({ first: "" });
      return json({ first: group.members[0] ?? "" });
    }
    case "ofone": {
      // The group magpie finds for one model more than one provider serves.
      const model = typeof input.model === "string" ? input.model : "";
      const found = await foundGroups(pool.providers, model);
      return json({ groups: found, jsRoutings: [] });
    }
    default:
      return json({ error: `${action}: ${MACHINE_ONLY}` }, 501);
  }
}

/**
 * Records (or, with `keep`, clears) a group's removal. A list that cannot be
 * read is unknown: writing over it would resurrect every earlier removal, so
 * the write is refused instead.
 */
async function rememberDeleted(store: Store, id: string, keep = false): Promise<boolean> {
  let ids: string[];
  try {
    const raw = await store.get("groups.deleted.json");
    ids = Array.isArray(raw) ? raw.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return false;
  }
  if (keep) {
    if (!ids.includes(id)) return true;
    await store.put("groups.deleted.json", ids.filter((value) => value !== id));
    return true;
  }
  if (ids.includes(id)) return true;
  await store.put("groups.deleted.json", [...ids, id]);
  return true;
}

/**
 * The groups magpie finds: a model more than one provider serves under the
 * same id, reported and never saved (the Go app derives them each time too).
 */
export async function foundGroups(providers: Provider[], only = ""): Promise<Record<string, unknown>[]> {
  const counts = new Map<string, string[]>();
  for (const provider of providers) {
    if (!provider.enabled) continue;
    for (const model of provider.models) {
      if (only && model.id !== only) continue;
      const list = counts.get(model.id) ?? [];
      list.push(provider.id);
      counts.set(model.id, list);
    }
  }
  return [...counts.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([model, list]) => ({
      id: `auto/${model}`,
      name: model,
      auto: true,
      members: list.map((provider) => `${provider}/${model}`),
      routing: "smart",
      memberInfo: list.map((provider) => ({ id: `${provider}/${model}`, name: model, provider, icon: provider })),
    }));
}

function membersOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const member of value) {
    if (typeof member === "string" && member) {
      out.push(member);
      continue;
    }
    if (member && typeof member === "object") {
      const pair = member as { id?: string; provider?: string; model?: string };
      if (pair.id) out.push(pair.id);
      else if (pair.provider && pair.model) out.push(`${pair.provider}/${pair.model}`);
    }
  }
  return out;
}

function staysOf(value: unknown): Group["stays"] {
  return value === "session" || value === "turn" || value === "off" ? value : "auto";
}

function modeOf(value: unknown): RoutingMode {
  const known: RoutingMode[] = ["order", "rotate", "usage", "weight", "smart", "cheap", "fast"];
  const mode = typeof value === "string" ? (value as RoutingMode) : "order";
  return known.includes(mode) ? mode : "order";
}

async function historyOf(store: Store, recent?: (limit: number) => Promise<{ at: number; provider: string; model: string; status: number; millis: number; agent: string; attempts?: unknown }[]>): Promise<Record<string, unknown>[]> {
  if (recent) {
    // The same rows the Usage page reads, so a cleared ledger is empty here too.
    return (await recent(100)).map((row) => ({
      at: row.at,
      model: row.model,
      provider: row.provider,
      status: row.status,
      millis: row.millis,
      agent: row.agent,
      attempts: row.attempts ?? [],
      ref: row.provider && row.model ? `${row.provider}/${row.model}` : "",
    }));
  }
  const keys = (await store.list("usage/row/").catch(() => [] as string[])).sort().slice(-100).reverse();
  const rows = await Promise.allSettled(keys.map((key) => store.get(key)));
  const out: Record<string, unknown>[] = [];
  for (const row of rows) {
    if (row.status !== "fulfilled" || !row.value || typeof row.value !== "object") continue;
    const record = row.value as Record<string, unknown>;
    out.push({
      at: record.at,
      model: record.model,
      provider: record.provider,
      status: record.status,
      millis: record.millis,
      agent: record.agent,
      attempts: record.attempts ?? [],
      ref: record.provider && record.model ? targetRef({ provider: { id: String(record.provider) } as Provider, model: String(record.model) }) : "",
    });
  }
  return out;
}
