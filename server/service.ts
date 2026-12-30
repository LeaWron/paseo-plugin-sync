import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  item,
  manifest,
  request,
  type Result,
  type Item,
} from "../shared/sync";
export interface Cli {
  list(): Promise<unknown>;
  install(source: string, beforeWrite: () => Promise<void>): Promise<void>;
}
const raw = z
  .array(
    z.object({
      id: item.shape.id,
      enabled: z.boolean(),
      status: z.string(),
      npm: z.object({ version: z.string() }).optional(),
      installation: z
        .object({
          currentRevision: z.string().optional(),
          identity: z.object({
            kind: z.string(),
            registry: z.object({ url: z.string(), id: z.string() }).optional(),
          }),
        })
        .optional(),
    }),
  )
  .max(500);
export function inventory(data: unknown) {
  const list = raw.parse(data);
  if (new Set(list.map((x) => x.id)).size !== list.length) throw Error();
  return list.map((x) => {
    const identity = x.installation?.identity,
      r = identity?.registry;
    return {
      ...item.parse({
        id: x.id,
        enabled: x.enabled,
        version:
          item.shape.version.safeParse(
            identity?.kind === "git"
              ? x.installation?.currentRevision
              : (x.npm?.version ?? x.installation?.currentRevision),
          ).data ?? null,
        source:
          r?.url === "https://plugins.paseo.sh" &&
          ["npm", "git"].includes(identity!.kind)
            ? (item.shape.source.safeParse(r.id).data ?? null)
            : null,
      }),
      status: x.status,
    };
  });
}
function reason(x: Item, all: Item[], local: Item[]) {
  if (x.id === "paseo-plugin-sync" || x.source?.endsWith("/paseo-plugin-sync"))
    return "同步工具自身";
  if (!x.enabled) return "来源已禁用";
  if (!x.source) return "无官方来源";
  if (
    all.some((y) => y.id !== x.id && y.source === x.source) ||
    local.some((y) => (x.id === y.id) !== (x.source === y.source))
  )
    return "来源冲突";
  const found = local.find((y) => y.id === x.id);
  return found ? (found.enabled ? "已有" : "目标已禁用") : "缺失";
}
export function service(gate = { busy: false }) {
  const plans = new Map<
    string,
    { target: string; expires: number; items: Map<string, Item> }
  >();

  return async (
    target: string,
    cli: Cli,
    input: unknown,
    origin?: Cli,
    owner = "",
  ): Promise<Result> => {
    const q = request.parse(input);
    if (q.op === "hosts" || q.op === "spaces" || (q.op === "scan" && !origin))
      throw Error();
    const dest =
      q.op === "scan" || q.op === "install" ? q.destination : undefined;
    if (Boolean(dest) !== Boolean(origin)) throw Error();
    const binding = JSON.stringify([
      owner,
      target,
      dest?.serverId,
      dest?.workspaceId,
    ]);
    if (gate.busy) return { target, error: "正在执行其他操作，请稍后重试" };
    gate.busy = true;
    try {
      for (const [k, p] of plans) if (p.expires < Date.now()) plans.delete(k);
      if (q.op === "install") {
        const plan = plans.get(q.token),
          x = plan?.items.get(q.id);
        if (!x?.source || plan?.target !== binding)
          return { target, error: "预览已失效，请重新核对" };
        plan.items.delete(q.id);
        if (origin) {
          const current = inventory(await origin.list());
          const live = current.find((y) => y.id === x.id);
          if (
            !live ||
            live.source !== x.source ||
            live.status !== "running" ||
            reason(live, current, []) !== "缺失"
          )
            return { target, error: "源插件状态或来源已变化，请重新扫描" };
        }
        if (reason(x, [x], inventory(await cli.list())) !== "缺失")
          return { target, error: "目标已变化，请刷新" };
        try {
          if (plan.expires <= Date.now()) throw Error();
          await cli.install(x.source, async () => {
            if (origin) {
              const latest = inventory(await origin.list());
              const live = latest.find((y) => y.id === x.id);
              if (
                !live ||
                live.source !== x.source ||
                live.status !== "running" ||
                reason(live, latest, []) !== "缺失"
              )
                throw Error();
            }
            if (plan.expires <= Date.now()) throw Error();
          });
        } catch {
          return { target, error: "安装未确认，请刷新检查市场连接和权限" };
        }
        const found = inventory(await cli.list()).find(
          (y) => y.id === x.id && y.source === x.source && y.enabled,
        );
        return found && found.status === "running"
          ? { target }
          : { target, error: "未验证到同来源插件已加载，请检查插件状态" };
      }
      const local = inventory(await cli.list());
      if (q.op === "export")
        return {
          target,
          text: JSON.stringify(
            manifest.parse({
              format: 1,
              plugins: local.map(({ status, ...x }) => x),
            }),
            null,
            2,
          ),
        };
      let all: Item[];
      if (q.op === "scan") {
        all = inventory(await origin!.list()).map(({ status, ...x }) => ({
          ...x,
          enabled: x.enabled && status === "running",
        }));
      } else
        try {
          all = manifest.parse(JSON.parse(q.text.trim())).plugins;
        } catch {
          return {
            target,
            error: "清单格式错误，或包含重复标识、额外字段或非法来源",
          };
        }
      const rows = all.map((x) => ({ ...x, reason: reason(x, all, local) }));
      const token = randomUUID();
      if (plans.size >= 16) plans.delete(plans.keys().next().value!);
      plans.set(token, {
        target: binding,
        expires: Date.now() + 600000,
        items: new Map(
          rows.filter((x) => x.reason === "缺失").map((x) => [x.id, x]),
        ),
      });
      return { target, rows, token };
    } catch {
      return {
        target,
        error: origin
          ? "远程操作未确认，请检查连接、工作区与两端 CLI 身份，重新扫描后再试"
          : "无法验证本机 CLI 或清单，请检查路径、服务身份与运行状态",
      };
    } finally {
      gate.busy = false;
    }
  };
}
