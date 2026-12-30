import type { Endpoint, FleetHost } from "../shared/fleet";
export type Mode = "oneWay" | "pair" | "group";
export function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
export function plan(
  mode: Mode,
  sources: string[],
  targets: string[],
  hosts: FleetHost[],
  settings: Map<string, Endpoint>,
) {
  const dest = mode === "oneWay" ? targets : sources;
  if (
    !sources.length ||
    !dest.length ||
    sources.length > 32 ||
    dest.length > 32
  )
    return;
  if (
    mode === "oneWay"
      ? sources.some((id) => dest.includes(id))
      : mode === "pair"
        ? sources.length !== 2
        : sources.length < 2
  )
    return;
  const endpoints = new Map<string, Endpoint>();
  for (const id of [...sources, ...dest]) {
    const h = hosts.find((x) => x.serverId === id && x.online);
    if (!h) return;
    const e = settings.get(id);
    if (h.local) endpoints.set(id, { serverId: id });
    else if (e?.workspaceId && e.platform && e.serverId === id)
      endpoints.set(id, e);
    else return;
  }
  return {
    sources: sources.map((id) => endpoints.get(id)!),
    targets: dest.map((id) => endpoints.get(id)!),
  };
}
export function clientOnly<T extends { serverId: string }>(
  known: readonly T[],
  hosts: FleetHost[],
  local: string,
) {
  const seen = new Set([local, ...hosts.map((h) => h.serverId)]);
  return known.filter((h) => {
    if (seen.has(h.serverId)) return false;
    seen.add(h.serverId);
    return true;
  });
}

// A daemon can appear through more than one registered connection.
export function distinctHosts(hosts: FleetHost[]) {
  const byId = new Map<string, FleetHost>();
  const anonymous: FleetHost[] = [];
  for (const h of hosts) {
    if (!h.serverId) {
      anonymous.push(h);
      continue;
    }
    const previous = byId.get(h.serverId);
    if (
      !previous ||
      h.local ||
      (!previous.local && !previous.online && h.online)
    )
      byId.set(h.serverId, h);
  }
  return [...byId.values(), ...anonymous];
}
export function displayName(label: string, fallback: string) {
  return /:\/\/|[?&]|@|password|token|secret|bearer\s|[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/i.test(
    label,
  )
    ? fallback
    : label || fallback;
}
export const wrap = (s: string) => s.replace(/\S{16}/gu, "$&\u200b");
