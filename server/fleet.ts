import { randomUUID } from "node:crypto";
import {
  fleetRequest,
  type Endpoint,
  type FleetRow,
  type FleetJob,
  type FleetStep,
  type FleetResult,
} from "../shared/fleet";
import { inventory, type Cli } from "./service";

type Access = (endpoint: Endpoint) => Cli;
type Plugin = ReturnType<typeof inventory>[number];
type Origin = Plugin & { from: string };
type Plan = {
  owner: string;
  manager: string;
  expiresAt: number;
  sources: Endpoint[];
  nodes: Map<string, Endpoint>;
  actions: Map<string, FleetRow>;
};

function usable(p: Plugin) {
  return p.enabled && p.status === "running" && !!p.source;
}
function conflicts(p: Plugin, other: Plugin) {
  return (p.id === other.id) !== (p.source === other.source);
}
function reason(p: Origin, all: Origin[], dest: Plugin[]): FleetRow["reason"] {
  if (p.id === "paseo-plugin-sync" || p.source?.endsWith("/paseo-plugin-sync"))
    return "self";
  if (!p.enabled) return "disabled";
  if (!p.source) return "unofficial";
  if (!usable(p)) return "inactive";
  if (all.some((x) => conflicts(p, x)) || dest.some((x) => conflicts(p, x)))
    return "conflict";
  const existing = dest.find((x) => x.id === p.id);
  return existing
    ? existing.enabled
      ? "existing"
      : "target_disabled"
    : "missing";
}
async function read(access: Access, e: Endpoint) {
  return inventory(await access(e).list()).map((p) => ({
    ...p,
    from: e.serverId,
  }));
}
async function perform(
  plan: Plan,
  step: FleetStep,
  access: Access,
  cancelled: () => boolean,
  unavailable: Set<string>,
) {
  step.status = "checking";
  let outcome: FleetStep["status"] = "unavailable";
  try {
    const dest = access(plan.nodes.get(step.to)!);
    await dest.install(step.source!, async () => {
      // The CLI invokes this guard after verifying the destination connection.
      const all: Origin[] = [];
      for (const e of plan.sources) {
        if (cancelled()) break;
        // Recheck even previously unavailable peers for newly visible conflicts.
        const cli = access(e);
        let data: unknown;
        try {
          data = await cli.list();
        } catch {
          unavailable.add(e.serverId);
          if (e.serverId === step.from || e.serverId === step.to) throw Error();
          continue;
        }
        for (const p of inventory(data)) all.push({ ...p, from: e.serverId });
      }
      if (cancelled()) {
        outcome = "cancelled";
        throw Error();
      }
      const p = all.find((x) => x.from === step.from && x.id === step.id);
      const target = inventory(await dest.list());
      if (
        !p ||
        p.source !== step.source ||
        p.version !== step.version ||
        reason(p, all, target) !== "missing"
      ) {
        outcome = "changed";
        throw Error();
      }
      if (cancelled()) {
        outcome = "cancelled";
        throw Error();
      }
      outcome = "unverified";
      step.status = "installing";
    });
    const after = inventory(await dest.list());
    const found = after.find(
      (x) => x.id === step.id && x.source === step.source,
    );
    step.status =
      found && usable(found) && !after.some((x) => conflicts(found, x))
        ? "verified"
        : "unverified";
  } catch {
    step.status = outcome;
  }
}

export function fleetService(
  background: ((manager: string) => Access) | undefined,
  notify: (job: FleetJob) => Promise<unknown>,
  gate = { busy: false },
) {
  const plans = new Map<string, Plan>();
  const history: { owner: string; job: FleetJob }[] = [];
  let stopped = false;
  async function run(plan: Plan, job: FleetJob, authorized: Access) {
    const cancelled = () => stopped || job.status === "cancelling";
    const unavailable = new Set<string>();
    const blocked = new Set<string>();
    try {
      for (const step of job.steps) {
        if (cancelled()) {
          step.status = "cancelled";
          continue;
        }
        if (
          blocked.has(step.to) ||
          unavailable.has(step.from) ||
          unavailable.has(step.to)
        ) {
          step.status = "unavailable";
          continue;
        }
        await perform(plan, step, authorized, cancelled, unavailable);
        if (
          !unavailable.has(step.from) &&
          (step.status === "unavailable" || step.status === "unverified")
        )
          blocked.add(step.to);
      }
    } catch {
      for (const step of job.steps)
        if (step.status === "queued") step.status = "unavailable";
    } finally {
      job.status = cancelled()
        ? "cancelled"
        : job.steps.every((s) => s.status === "verified")
          ? "completed"
          : "partial";
      gate.busy = false;
    }
    if (!stopped)
      try {
        await notify(job);
      } catch {
        /* Delivery is best effort. */
      }
  }
  async function execute(
    owner: string,
    manager: string,
    input: unknown,
    caller: Access,
    authorize?: (sources: Endpoint[], targets: Endpoint[]) => Promise<Access>,
  ): Promise<FleetResult> {
    const parsed = fleetRequest.safeParse(input);
    if (!parsed.success || stopped || !owner || !manager)
      return { error: "invalid" };
    const q = parsed.data;
    for (const [id, p] of plans)
      if (p.expiresAt <= Date.now()) plans.delete(id);
    if (q.op === "jobs")
      return {
        jobs: structuredClone(
          history.filter((h) => h.owner === owner).map((h) => h.job),
        ),
      };
    if (q.op === "cancel") {
      const job = history.find(
        (h) => h.owner === owner && h.job.jobId === q.jobId,
      )?.job;
      if (!job) return { error: "invalid" };
      if (job.status === "running") job.status = "cancelling";
      return { job: structuredClone(job) };
    }
    if (q.op === "start") {
      const plan = plans.get(q.token);
      if (!plan || plan.owner !== owner || plan.manager !== manager)
        return { error: "expired" };
      if (gate.busy) return { error: "busy" };
      if (
        new Set(q.actionIds).size !== q.actionIds.length ||
        q.actionIds.some((id) => !plan.actions.has(id))
      )
        return { error: "invalid" };
      let authorized: Access | undefined;
      if (authorize) {
        const targets = new Set(
          q.actionIds.map((id) => plan.actions.get(id)!.to),
        );
        try {
          authorized = await authorize(
            plan.sources,
            [...targets].map((id) => plan.nodes.get(id)!),
          );
        } catch {
          plans.delete(q.token);
          return { error: "unavailable" };
        }
        if (
          stopped ||
          plans.get(q.token) !== plan ||
          plan.expiresAt <= Date.now()
        )
          return { error: "expired" };
        if (gate.busy) return { error: "busy" };
      }
      authorized ??= background?.(manager);
      if (!authorized) return { error: "unavailable" };
      plans.delete(q.token);
      const job: FleetJob = {
        jobId: randomUUID(),
        createdAt: Date.now(),
        status: "running",
        steps: q.actionIds.map((id) => ({
          ...plan.actions.get(id)!,
          status: "queued",
        })),
      };
      history.unshift({ owner, job });
      history.splice(10);
      gate.busy = true;
      setImmediate(() => void run(plan, job, authorized));
      return { job: structuredClone(job) };
    }
    if (q.op !== "preview") return { error: "invalid" };
    const nodes = new Map<string, Endpoint>();
    for (const group of [q.sources, q.targets]) {
      if (new Set(group.map((e) => e.serverId)).size !== group.length)
        return { error: "invalid" };
      for (const e of group) {
        const old = nodes.get(e.serverId);
        if (
          e.serverId === manager
            ? e.platform || e.workspaceId
            : !e.platform || !e.workspaceId
        )
          return { error: "invalid" };
        if (
          old &&
          (old.platform !== e.platform || old.workspaceId !== e.workspaceId)
        )
          return { error: "invalid" };
        nodes.set(e.serverId, e);
      }
    }
    const data = new Map<string, Origin[]>();
    for (const e of nodes.values()) {
      try {
        data.set(e.serverId, await read(caller, e));
      } catch {
        return { error: "unavailable", serverId: e.serverId };
      }
    }
    if (stopped) return { error: "unavailable" };
    const all = q.sources.flatMap((e) => data.get(e.serverId)!);
    const union = new Map<string, Origin>();
    for (const p of all) {
      const key = JSON.stringify([p.id, p.source]);
      const old = union.get(key);
      if (!old || (!usable(old) && usable(p))) union.set(key, p);
    }
    if (union.size * q.targets.length > 5000) return { error: "too_large" };
    const rows: FleetRow[] = [],
      actions = new Map<string, FleetRow>();
    for (const { serverId: to } of q.targets)
      for (const p of union.values()) {
        const why = reason(p, all, data.get(to)!);
        const { status, ...fields } = p;
        const row = {
          ...fields,
          to,
          reason: why,
          actionId: why === "missing" ? randomUUID() : null,
        };
        rows.push(row);
        if (row.actionId) actions.set(row.actionId, row);
      }
    const token = randomUUID(),
      expiresAt = Date.now() + 300000;
    if (plans.size >= 16) plans.delete(plans.keys().next().value!);
    plans.set(token, {
      manager,
      owner,
      expiresAt,
      nodes,
      sources: q.sources,
      actions,
    });
    return { rows, token, expiresAt };
  }
  return {
    execute,
    stop() {
      stopped = true;
      plans.clear();
      history.length = 0;
    },
  };
}
