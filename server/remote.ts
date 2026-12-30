import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { randomUUID, createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { destination, item, type Destination } from "../shared/sync";

import { command, posixCommand } from "../shared/directCommands";
export { command };
import { z } from "zod";

type PaseoApi = PluginHandlerContext["paseo"];
export type Hosts = Pick<PaseoApi["hosts"], "list" | "client">;
export function directory(hosts: Hosts) {
  return bounded(hosts.list());
}
export async function online(hosts: Hosts) {
  const { self, hosts: entries } = await directory(hosts);
  return entries.flatMap((h) =>
    h.enabled &&
    h.status === "online" &&
    h.serverId &&
    h.serverId !== self.serverId &&
    destination.shape.serverId.safeParse(h.serverId).success
      ? [{ key: h.serverId, label: h.label || h.serverId }]
      : [],
  );
}
async function bounded<T>(work: Promise<T>, ms = 8000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function connected<T>(
  hosts: Hosts,
  id: string,
  fn: (api: PaseoApi, spaces: { key: string; label: string }[]) => Promise<T>,
) {
  async function check() {
    if (!(await online(hosts)).some((h) => h.key === id)) throw Error();
  }
  await check();
  const pending = hosts.client(id);
  let api: PaseoApi;
  try {
    api = await bounded(pending);
  } catch (e) {
    void pending.then((a) => a.dispose()).catch(() => {});
    throw e;
  }
  try {
    const spaces = [];
    let cursor: string | undefined;
    do {
      const { entries, pageInfo } = await bounded(
        api.workspaces.list({ page: { limit: 100, cursor } }),
      );
      for (const w of entries)
        spaces.push({
          key: w.id,
          label: w.projectDisplayName || w.workspaceDirectory || w.id,
        });
      cursor = pageInfo.nextCursor ?? undefined;
      if (spaces.length > 5000 || (cursor && !entries.length)) throw Error();
    } while (cursor);
    await check();
    return await fn(api, spaces);
  } finally {
    await bounded(api.dispose(), 2000);
  }
}
export function workspaces(hosts: Hosts, id: string) {
  return connected(hosts, id, async (_, spaces) => spaces);
}

export function frame(lines: string[], nonce: string) {
  const text = stripVTControlCharacters(lines.join("")).replace(/\s/g, "");
  const start = text.indexOf(nonce + ":");
  if (start < 0) return;
  const body = text.slice(start + nonce.length + 1);
  if (body.startsWith("FAIL")) throw Error();
  const end = body.indexOf(":END");
  if (end < 0) return;
  return decodeBody(body.slice(0, end));
}
export function decodeBody(body: string) {
  if (body.length > 524288) throw Error();
  const match = /^([A-F0-9]{64}):([A-Za-z0-9+/]+={0,2})$/.exec(body);
  if (!match) throw Error();
  const bytes = Buffer.from(match[2], "base64");
  if (
    bytes.toString("base64") !== match[2] ||
    createHash("sha256").update(bytes).digest("hex").toUpperCase() !== match[1]
  )
    throw Error();
  const json = gunzipSync(bytes, { maxOutputLength: 4194304 });
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(json),
  );
}
export function remoteCli(hosts: Hosts, d: Destination) {
  return fleetCli(hosts, { ...destination.parse(d), platform: "windows" });
}
const fleetTarget = destination.extend({
  platform: z.enum(["windows", "macos", "linux"]),
});
export function fleetCli(hosts: Hosts, target: z.infer<typeof fleetTarget>) {
  const d = fleetTarget.parse(target);
  function run(source?: string, beforeWrite?: () => Promise<void>) {
    return connected(hosts, d.serverId, async (api, spaces) => {
      if (!spaces.some((s) => s.key === d.workspaceId)) throw Error();
      if (beforeWrite) {
        await beforeWrite();
        if (!(await online(hosts)).some((h) => h.key === d.serverId))
          throw Error();
      }
      const nonce = randomUUID();
      const pending = api.terminals.create({
        workspaceId: d.workspaceId,
        name: "Plugin Sync " + nonce,
        size: { cols: 160, rows: 80 },
        ...(d.platform === "windows"
          ? command(d.serverId, nonce, source)
          : posixCommand(d.platform, d.serverId, nonce, source)),
      });
      let terminal;
      try {
        terminal = await bounded(pending);
      } catch (e) {
        void pending.then((t) => t.kill()).catch(() => {});
        throw e;
      }
      try {
        const until = Date.now() + (source ? 90000 : 16000);
        while (Date.now() < until) {
          const { lines } = await bounded(
            terminal.capture({ stripAnsi: true, start: 0 }),
            Math.min(8000, until - Date.now()),
          );
          if (Date.now() >= until) throw Error();
          const result = frame(lines, nonce);
          if (result !== undefined) {
            if (source ? result !== true : !Array.isArray(result))
              throw Error();
            return result;
          }
          await delay(300);
        }
        throw Error();
      } finally {
        await bounded(terminal.kill(), 2500);
      }
    });
  }
  return {
    list: () => run(),
    async install(source: string, beforeWrite?: () => Promise<void>) {
      await run(item.shape.source.unwrap().parse(source), beforeWrite);
    },
  };
}
