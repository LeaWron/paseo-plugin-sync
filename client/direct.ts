import type { getPaseoClient } from "@getpaseo/plugin/client";
import {
  fleetRequest,
  fleetResult,
  type Endpoint,
  type FleetJob,
  type FleetRow,
  type FleetResult,
  type FleetStep,
} from "../shared/fleet";
import { destination } from "../shared/sync";
import {
  directOutput,
  type DirectInput,
  type DirectOutput,
  type Entry,
} from "../shared/direct";
import { command, posixCommand } from "../shared/directCommands";
import { displayName } from "./plan";

type Host = { serverId: string; label: string; status: string };
type Node = Required<Endpoint>;
type Origin = Entry & { from: string };
type Plan = {
  token: string;
  expiresAt: number;
  nodes: Map<string, Node>;
  sources: string[];
  actions: Map<string, FleetRow>;
};
type Scope = { abort?: () => void; stopped: boolean };
const usable = (p: Entry) => p.enabled && p.status === "running" && !!p.source;
const conflict = (a: Entry, b: Entry) =>
  (a.id === b.id) !== (a.source === b.source);
function reason(p: Origin, all: Origin[], dest: Entry[]): FleetRow["reason"] {
  if (p.id === "paseo-plugin-sync" || p.source?.endsWith("/paseo-plugin-sync"))
    return "self";
  if (!p.enabled) return "disabled";
  if (!p.source) return "unofficial";
  if (!usable(p)) return "inactive";
  if (all.some((x) => conflict(p, x)) || dest.some((x) => conflict(p, x)))
    return "conflict";
  const found = dest.find((x) => x.id === p.id);
  return !found ? "missing" : found.enabled ? "existing" : "target_disabled";
}
function stop(s: Scope) {
  s.stopped = true;
  s.abort?.();
}
function check(s: Scope) {
  if (s.stopped) throw Error();
}
async function bounded<T>(promise: Promise<T>, s?: Scope, ms = 8000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error()), ms);
        if (s) {
          s.abort = () => reject(Error());
          if (s.stopped) s.abort();
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (s) s.abort = undefined;
  }
}

// One instance per mounted foreground screen and management account/host.
// known() must read the latest useHosts snapshot. Borrowed APIs stay app-owned.
export function directSession(
  known: () => readonly Host[],
  borrow: typeof getPaseoClient,
  codec: (input: DirectInput) => Promise<DirectOutput>,
) {
  let closed = false,
    preview: Plan | undefined,
    scan: Scope | undefined,
    active: Scope | undefined;
  const accounts = new Map<string, string>();
  const history: FleetJob[] = [];
  function online(id: string) {
    const matches = known().filter((h) => h.serverId === id);
    if (closed || matches.length !== 1 || matches[0].status !== "online")
      throw Error();
  }
  async function nonce(s: Scope) {
    check(s);
    const x = directOutput.parse(await bounded(codec({ op: "nonce" }), s));
    if (!("nonce" in x)) throw Error();
    return x.nonce;
  }
  async function connect(id: string, s: Scope) {
    check(s);
    online(id);
    const api = borrow(id);
    const { currentAccount } = await bounded(api.access.status(), s);
    check(s);
    if (
      !currentAccount.id ||
      (accounts.has(id) && accounts.get(id) !== currentAccount.id)
    ) {
      revoke();
      throw Error();
    }
    accounts.set(id, currentAccount.id);
    const spaces: { key: string; label: string }[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      check(s);
      const { entries, pageInfo } = await bounded(
        api.workspaces.list({ page: { limit: 100, cursor } }),
        s,
      );
      for (const w of entries) {
        if (seen.has(w.id) || seen.size >= 5000) throw Error();
        seen.add(w.id);
        if (destination.shape.workspaceId.safeParse(w.id).success)
          spaces.push({
            key: w.id,
            label: displayName(w.projectDisplayName || w.id, w.id),
          });
      }
      cursor = pageInfo.nextCursor ?? undefined;
      if (cursor && !entries.length) throw Error();
    } while (cursor);
    check(s);
    online(id);
    return { api, spaces };
  }
  async function terminal(
    d: Node,
    s: Scope,
    write?: { source: string; sent: () => void },
  ) {
    const n = await nonce(s);
    const { api, spaces } = await connect(d.serverId, s);
    check(s);
    online(d.serverId);
    if (!spaces.some((w) => w.key === d.workspaceId)) throw Error();
    const spec =
      d.platform === "windows"
        ? command(d.serverId, n, write?.source)
        : posixCommand(d.platform, d.serverId, n, write?.source);
    const access = await bounded(api.access.status(), s);
    check(s);
    online(d.serverId);
    if (
      access.currentAccount.id !== accounts.get(d.serverId) ||
      !access.currentAccount.permissions.includes("workspace.write") ||
      (write && !access.currentAccount.permissions.includes("daemon.manage"))
    )
      throw Error();
    write?.sent();
    const pending = api.terminals.create({
      workspaceId: d.workspaceId,
      name: "Plugin Sync " + n,
      size: { cols: 160, rows: 80 },
      ...spec,
    });
    let t;
    try {
      t = await bounded(pending, s);
    } catch (e) {
      void pending.then((late) => late.kill()).catch(() => {});
      throw e;
    }
    try {
      const end = Date.now() + (write ? 90000 : 16000);
      while (Date.now() < end) {
        check(s);
        const { lines } = await bounded(
          t.capture({ stripAnsi: true, start: 0 }),
          s,
          Math.min(8000, end - Date.now()),
        );
        check(s);
        const text = lines.join("").replace(/\s/g, "");
        const prefix = n + ":";
        const i = text.indexOf(prefix);
        if (i >= 0) {
          const payload = text.slice(i + prefix.length);
          if (payload.startsWith("FAIL") || payload.includes(prefix))
            throw Error();
          const j = payload.indexOf(":END");
          if (j >= 0) {
            const body = payload.slice(0, j);
            if (
              !/^[A-F0-9]{64}:[A-Za-z0-9+/]+={0,2}$/.test(body) ||
              body.length > 524288
            )
              throw Error();
            const result = directOutput.parse(
              await bounded(codec({ op: "decode", nonce: n, body }), s),
            );
            if (write && "installed" in result) return [];
            if (!write && "entries" in result) return result.entries;
            throw Error();
          }
        }
        await bounded(new Promise((resolve) => setTimeout(resolve, 300)), s);
      }
      throw Error();
    } finally {
      await bounded(t.kill(), undefined, 2500);
    }
  }
  async function perform(
    plan: Plan,
    step: FleetStep,
    s: Scope,
    unavailable: Set<string>,
  ) {
    const dest = plan.nodes.get(step.to)!;
    step.status = "checking";
    let sent = false;
    try {
      const all: Origin[] = [];
      for (const from of plan.sources) {
        // Only an explicit offline state can exempt a peer from conflict checks.
        const matches = known().filter((h) => h.serverId === from);
        if (matches.length === 1 && matches[0].status === "offline") {
          unavailable.add(from);
          if (from === step.from || from === step.to) throw Error();
          continue;
        }
        all.push(
          ...(await terminal(plan.nodes.get(from)!, s)).map((x) => ({
            ...x,
            from,
          })),
        );
      }
      const current = await terminal(dest, s);
      const p = all.find((x) => x.from === step.from && x.id === step.id);
      if (
        !p ||
        p.source !== step.source ||
        p.version !== step.version ||
        reason(p, all, current) !== "missing"
      ) {
        step.status = "changed";
        return;
      }
      await terminal(dest, s, {
        source: step.source!,
        sent() {
          sent = true;
          step.status = "installing";
        },
      });
      const after = await terminal(dest, s);
      const found = after.find(
        (x) => x.id === step.id && x.source === step.source,
      );
      step.status =
        found && usable(found) && !after.some((x) => conflict(found, x))
          ? "verified"
          : "unverified";
    } catch {
      step.status = sent
        ? "unverified"
        : s.stopped
          ? "cancelled"
          : "unavailable";
    }
  }
  async function run(plan: Plan, job: FleetJob, s: Scope) {
    const unavailable = new Set<string>();
    const blocked = new Set<string>();
    for (const step of job.steps) {
      if (s.stopped) step.status = "cancelled";
      else if (
        blocked.has(step.to) ||
        unavailable.has(step.from) ||
        unavailable.has(step.to)
      )
        step.status = "unavailable";
      else {
        await perform(plan, step, s, unavailable);
        if (
          !unavailable.has(step.from) &&
          (step.status === "unavailable" || step.status === "unverified")
        )
          blocked.add(step.to);
      }
    }
    job.status = s.stopped
      ? "cancelled"
      : job.steps.every((x) => x.status === "verified")
        ? "completed"
        : "partial";
    active = undefined;
  }
  function revoke() {
    preview = undefined;
    if (scan) stop(scan);
    scan = undefined;
  }
  async function execute(input: unknown): Promise<FleetResult> {
    if (
      input &&
      typeof input === "object" &&
      "op" in input &&
      (input.op === "preview" || input.op === "spaces" || input.op === "hosts")
    )
      revoke();
    const parsed = fleetRequest.safeParse(input);
    if (closed || !parsed.success) return { error: "invalid" };
    const q = parsed.data;
    if (q.op === "hosts") {
      if (!active) accounts.clear();
      return {
        hosts: known()
          .filter(
            (h) => destination.shape.serverId.safeParse(h.serverId).success,
          )
          .map((h) => ({
            serverId: h.serverId,
            label: displayName(h.label, h.serverId),
            local: false,
            online: h.status === "online",
            status: h.status,
          })),
      };
    }
    if (q.op === "jobs") return fleetResult.parse({ jobs: history });
    if (q.op === "cancel") {
      const job = history.find((j) => j.jobId === q.jobId);
      if (!job) return { error: "invalid" };
      if (job.status === "running" && active) {
        job.status = "cancelling";
        stop(active);
      }
      return fleetResult.parse({ job });
    }
    if (active) return { error: "busy" };
    if (q.op === "start") {
      const plan = preview;
      if (!plan || q.token !== plan.token || Date.now() >= plan.expiresAt)
        return { error: "expired" };
      if (
        new Set(q.actionIds).size !== q.actionIds.length ||
        q.actionIds.some((id) => !plan.actions.has(id))
      )
        return { error: "invalid" };
      preview = undefined;
      const job: FleetJob = {
        jobId: plan.token,
        createdAt: Date.now(),
        status: "running",
        steps: q.actionIds.map((id) => ({
          ...plan.actions.get(id)!,
          status: "queued",
        })),
      };
      history.unshift(job);
      history.splice(10);
      active = { stopped: false };
      void run(plan, job, active);
      return fleetResult.parse({ job });
    }
    const s: Scope = (scan = { stopped: false });
    let serverId: string | undefined;
    try {
      if (q.op === "spaces")
        return { spaces: (await connect(q.serverId, s)).spaces };
      const nodes = new Map<string, Node>();
      for (const group of [q.sources, q.targets]) {
        if (new Set(group.map((x) => x.serverId)).size !== group.length)
          return { error: "invalid" };
        for (const { serverId: id, platform, workspaceId } of group) {
          const old = nodes.get(id);
          if (
            !platform ||
            !workspaceId ||
            (old &&
              (old.platform !== platform || old.workspaceId !== workspaceId))
          )
            return { error: "invalid" };
          nodes.set(id, { serverId: id, platform, workspaceId });
        }
      }
      const data = new Map<string, Entry[]>();
      for (const d of nodes.values()) {
        serverId = d.serverId;
        data.set(serverId, await terminal(d, s));
      }
      const sources = q.sources.map((x) => x.serverId);
      const all = sources.flatMap((from) =>
        data.get(from)!.map((p) => ({ ...p, from })),
      );
      const union = new Map<string, Origin>();
      for (const p of all) {
        const key = JSON.stringify([p.id, p.source]),
          old = union.get(key);
        if (!old || (!usable(old) && usable(p))) union.set(key, p);
      }
      if (union.size * q.targets.length > 5000) return { error: "too_large" };
      const token = await nonce(s);
      check(s);
      const expiresAt = Date.now() + 300000,
        rows: FleetRow[] = [],
        actions = new Map<string, FleetRow>();
      for (const { serverId: to } of q.targets)
        for (const p of union.values()) {
          const why = reason(p, all, data.get(to)!);
          // IDs are local indices scoped to the random single-use preview.
          const actionId =
            why === "missing"
              ? token.slice(0, -4) + rows.length.toString(16).padStart(4, "0")
              : null;
          const { status, ...fields } = p;
          const row = { ...fields, to, reason: why, actionId };
          rows.push(row);
          if (actionId) actions.set(actionId, row);
        }
      preview = { token, expiresAt, nodes, sources, actions };
      return fleetResult.parse({ token, expiresAt, rows });
    } catch {
      return { error: "unavailable", serverId };
    } finally {
      if (scan === s) scan = undefined;
    }
  }
  return {
    execute,
    revoke,
    dispose() {
      closed = true;
      revoke();
      if (active) stop(active);
    },
  };
}
