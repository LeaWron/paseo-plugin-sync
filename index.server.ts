import { direct } from "./shared/direct";
import { directCodec } from "./server/direct";
import { fleet, type Endpoint } from "./shared/fleet";
import { fleetService } from "./server/fleet";
import {
  directory,
  fleetCli,
  online,
  workspaces,
  remoteCli,
} from "./server/remote";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { service } from "./server/service";
import { localCli } from "./server/cli";
import { sync } from "./shared/sync";
export default function contribute(server: PluginServerContext) {
  server.handle(direct, directCodec);
  const gate = { busy: false };
  const execute = service(gate);
  const jobs = fleetService(
    undefined,
    (job) =>
      server.notifications.send({
        title: "Plugin Sync",
        body: `Verified / 已验证 ${job.steps.filter((s) => s.status === "verified").length}/${job.steps.length}`,
        key: job.jobId,
        open: { type: "screen", screenId: "sync" },
      }),
    gate,
  );
  server.handle(fleet, async (input, { paseo, account }) => {
    try {
      const { self, hosts } = await directory(paseo.hosts);
      const manager = self.serverId;
      if (input.op === "hosts")
        return {
          hosts: [
            {
              serverId: manager,
              label: manager,
              online: true,
              local: true,
              status: "online",
            },
            ...hosts.map((h) => ({
              serverId: h.serverId ?? null,
              label: h.label || h.serverId || "—",
              local: false,
              online:
                h.enabled &&
                h.status === "online" &&
                !!h.serverId &&
                h.serverId !== manager,
              status: h.enabled ? h.status : "disabled",
            })),
          ],
        };
      if (input.op === "spaces")
        return { spaces: await workspaces(paseo.hosts, input.serverId) };
      if (!account.id) throw Error();
      const canManage = account.permissions.includes("daemon.manage");
      const canRead = canManage || account.permissions.includes("daemon.read");
      const canRoute =
        account.permissions.includes("hub.execute") &&
        account.permissions.includes("workspace.write");
      if (input.op === "preview") {
        for (const e of [...input.sources, ...input.targets])
          if (e.serverId === manager ? !canRead : !canRoute) throw Error();
      }
      return await jobs.execute(
        account.id,
        manager,
        input,
        access(paseo.hosts, manager),
        async (sources, targets) => {
          const writes = new Set(targets.map((e) => e.serverId));
          if (writes.size && !canManage) throw Error();
          const identities = new Map<string, string>();

          for (const e of new Map(
            [...sources, ...targets].map((e) => [e.serverId, e]),
          ).values()) {
            if (e.serverId === manager) {
              if (!canRead) throw Error();
              continue;
            }
            if (!canRoute) throw Error();
            try {
              const scoped = checkedHosts(
                paseo.hosts,
                e.serverId,
                writes.has(e.serverId),
                identities,
              );
              const spaces = await workspaces(scoped, e.serverId);
              if (!spaces.some((s) => s.key === e.workspaceId)) throw Error();
            } catch {
              identities.delete(e.serverId);
              if (sources.some((s) => s.serverId === e.serverId)) throw Error();
            }
          }
          if (
            !targets.some(
              (e) => e.serverId === manager || identities.has(e.serverId),
            )
          )
            throw Error();
          return access(server.paseo.hosts, manager, writes, identities);
        },
      );
    } catch {
      return { error: "unavailable" as const };
    }
  });
  server.handle(sync, async (input, { paseo, account }) => {
    try {
      const { self } = await directory(paseo.hosts);
      const target = self.serverId;
      if (input.op === "hosts")
        return { target, choices: await online(paseo.hosts) };
      if (input.op === "spaces")
        return {
          target,
          choices: await workspaces(paseo.hosts, input.serverId),
        };
      if (
        !account.id ||
        (!account.permissions.includes("daemon.read") &&
          !account.permissions.includes("daemon.manage"))
      )
        throw Error();
      if (
        input.op === "install" &&
        !input.destination &&
        !account.permissions.includes("daemon.manage")
      )
        throw Error();
      const local = localCli(target);
      if ("destination" in input && input.destination) {
        const d = input.destination;
        if (
          !account.permissions.includes("hub.execute") ||
          !account.permissions.includes("workspace.write") ||
          (input.op === "install" &&
            !account.permissions.includes("daemon.manage"))
        )
          throw Error();
        return await execute(
          target + " → " + d.serverId + " / " + d.workspaceId,
          remoteCli(
            checkedHosts(paseo.hosts, d.serverId, input.op === "install"),
            d,
          ),
          input,
          local,
          account.id,
        );
      }
      return await execute(target, local, input, undefined, account.id);
    } catch {
      return {
        target: "未知",
        error: "无法验证连接，请检查目标在线状态、权限和本机 CLI",
      };
    }
  });
  return jobs.stop;
}

function access(
  hosts: Hosts,
  manager: string,
  writes = new Set<string>(),
  pins?: Map<string, string>,
) {
  return (e: Endpoint) => {
    if (e.serverId === manager) return localCli(manager);
    if (!e.platform || !e.workspaceId) throw Error();
    return fleetCli(
      checkedHosts(hosts, e.serverId, writes.has(e.serverId), pins, !!pins),
      {
        serverId: e.serverId,
        workspaceId: e.workspaceId,
        platform: e.platform,
      },
    );
  };
}

// Routed sessions have no daemon account for access.status(). The directory
// reports the authenticated link grants. Pin that link across the caller and
// background clients, and recheck it on the workspace preflight before use.
type Hosts = Parameters<typeof directory>[0];
function checkedHosts(
  hosts: Hosts,
  id: string,
  write: boolean,
  identities = new Map<string, string>(),
  background = false,
): Hosts {
  function verify(
    entries: Awaited<ReturnType<Hosts["list"]>>["hosts"],
    id: string,
  ) {
    const matches = entries.filter(
      (h) => h.serverId === id && h.enabled && h.status === "online",
    );
    const h = matches[0];
    if (
      matches.length !== 1 ||
      !h.registrationId ||
      !h.connectedAt ||
      !h.permissions?.includes("workspace.write") ||
      (write && !h.permissions.includes("daemon.manage"))
    )
      throw Error();
    const key = JSON.stringify([h.registrationId, h.connectedAt]);
    if ((background || identities.has(id)) && identities.get(id) !== key)
      throw Error();
    identities.set(id, key);
  }

  return {
    async list() {
      const result = await hosts.list();
      verify(result.hosts, id);
      return result;
    },
    async client(requested) {
      if (requested !== id || !identities.has(id)) throw Error();
      return hosts.client(id);
    },
  };
}
