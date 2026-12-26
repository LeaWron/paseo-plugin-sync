import { directory, online, workspaces, remoteCli } from "./server/remote";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { service } from "./server/service";
import { localCli } from "./server/cli";
import { sync } from "./shared/sync";
export default function contribute(server: PluginServerContext) {
  const execute = service();
  server.handle(sync, async (input, { paseo }) => {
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
      const local = localCli(target);
      if ("destination" in input && input.destination) {
        const d = input.destination;
        return await execute(
          target + " → " + d.serverId + " / " + d.workspaceId,
          remoteCli(paseo.hosts, d),
          input,
          local,
        );
      }
      return await execute(target, local, input);
    } catch {
      return {
        target: "未知",
        error: "无法验证连接，请检查目标在线状态、权限和本机 CLI",
      };
    }
  });
  return () => {};
}
