import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { service, inventory } from "./server/service";
import { request } from "./shared/sync";
const x = {
  id: "alpha",
  enabled: true,
  version: "1.0.0",
  source: "team/alpha",
};
const installed = {
  ...x,
  status: "running",
  path: "/secret",
  npm: { version: x.version },
  installation: {
    identity: {
      kind: "npm",
      registry: { url: "https://plugins.paseo.sh", id: x.source },
    },
  },
};
function setup() {
  const run = service(),
    calls: string[] = [],
    local: unknown[] = [];
  const cli = {
    list: async () => local,
    install: async (source: string) => {
      calls.push(source);
      local.push(installed);
    },
  };
  const preview = (plugins: unknown[] = [x]) =>
    run("me", cli, {
      op: "preview",
      text: JSON.stringify({ format: 1, plugins }),
    });
  const install = (token?: string, target = "me") =>
    run(target, cli, { op: "install", id: "alpha", confirm: true, token });
  return { run, cli, local, calls, preview, install };
}
test("redaction and registry origin", async () => {
  const { run, cli, local } = setup();
  local.push(installed);
  assert.deepEqual(
    JSON.parse((await run("me", cli, { op: "export" })).text!).plugins,
    [x],
  );
  assert.equal(
    inventory([
      {
        ...installed,
        installation: {
          identity: {
            kind: "git",
            registry: { url: "https://plugins.paseo.sh.evil", id: x.source },
          },
        },
      },
    ])[0].source,
    null,
  );
});
test("invalid inputs", async () => {
  const { preview } = setup();
  for (const entries of [
    [x, x],
    [{ ...x, path: "secret" }],
    ...["../x", "--flag", "a/b;id", "a/b/c", "a/b\n", "a/b&whoami"].map(
      (source) => [{ ...x, source }],
    ),
  ])
    assert.ok((await preview(entries)).error);
  assert.equal(
    request.safeParse({
      op: "install",
      id: "alpha",
      token: crypto.randomUUID(),
      confirm: false,
    }).success,
    false,
  );
});
test("skip state", async () => {
  const { preview, local } = setup();
  local.push(installed);
  const p = await preview([
    x,
    { ...x, id: "beta", source: null },
    { ...x, id: "gamma", enabled: false, source: "t/gamma" },
    { ...x, id: "paseo-plugin-sync", source: null },
  ]);
  assert.deepEqual(
    p.rows?.map((r) => r.reason),
    ["已有", "无官方来源", "来源已禁用", "同步工具自身"],
  );
  assert.equal(
    (await preview([{ ...x, source: "other/alpha" }])).rows?.[0].reason,
    "来源冲突",
  );
});
test("target binding, concurrency and replay", async () => {
  const { preview, install, calls } = setup(),
    { token } = await preview();
  assert.ok((await install(token, "other")).error);
  const results = await Promise.all([install(token), install(token)]);
  assert.equal(results.filter((r) => !r.error).length, 1);
  assert.ok((await install(token)).error);
  assert.deepEqual(calls, [x.source]);
});
test("refresh before write", async () => {
  const { preview, install, calls, local } = setup(),
    { token } = await preview();
  local.push(installed);
  assert.ok((await install(token)).error);
  assert.equal(calls.length, 0);
});
test("failed validation, retry with fresh plan", async () => {
  const { preview, install, cli } = setup(),
    save = cli.install;
  cli.install = async () => {};
  assert.ok((await install((await preview()).token)).error);
  cli.install = async () => {
    throw Error("/secret");
  };
  assert.doesNotMatch(
    (await install((await preview()).token)).error!,
    /secret/,
  );
  cli.install = save;
  assert.equal((await install((await preview()).token)).error, undefined);
});
import { desktopScripts, desktopCommand } from "./server/cli";
test("Desktop paths and fixed cmd templates", () => {
  const [system, user] = desktopScripts({
    ProgramFiles: "C:\\Program Files",
    LOCALAPPDATA: "D:\\A B\\AppData\\Local",
  });
  assert.equal(system, "C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd");
  assert.equal(
    user,
    "D:\\A B\\AppData\\Local\\Programs\\Paseo\\resources\\bin\\paseo.cmd",
  );
  const cmd = (args: string[], home = "D:\\A B\\.paseo") =>
    desktopCommand(user, home, args, "C:\\Windows");
  for (const args of [
    ["status"],
    ["plugin", "ls"],
    ["plugin", "install", "plugins.paseo.sh/team/alpha"],
  ]) {
    const r = cmd(args);
    assert.equal(r.file, "C:\\Windows\\System32\\cmd.exe");
    assert.doesNotMatch(r.argv.join(" "), /A B|team/);
    assert.equal(r.vars.PASEO_SYNC_SCRIPT, user);
  }
  for (const tail of ["&dir", "%PATH%", "\n", " --force", "|x", '"']) {
    assert.throws(() =>
      cmd(["plugin", "install", "plugins.paseo.sh/team/alpha" + tail]),
    );
    assert.throws(() => cmd(["status"], "C:\\bad" + tail + "%"));
  }
  assert.throws(() => cmd(["plugin", "ls", "--host"]));
});
test("git hash retained, conflicting aliases blocked", async () => {
  const revision = "ab".repeat(20);
  assert.equal(
    inventory([
      {
        ...installed,
        installation: {
          currentRevision: revision,
          identity: { ...installed.installation.identity, kind: "git" },
        },
      },
    ])[0].version,
    revision,
  );
  const { preview, install, calls } = setup();
  const p = await preview([x, { ...x, id: "beta" }]);
  assert.deepEqual(
    p.rows?.map((r) => r.reason),
    ["来源冲突", "来源冲突"],
  );
  assert.ok((await install(p.token)).error);
  assert.deepEqual(calls, []);
});
test("one selected item, fresh preview after target changes", async () => {
  const { preview, install, calls, local } = setup();
  const p = await preview([x, { ...x, id: "beta", source: "team/beta" }]);
  assert.equal((await install(p.token)).error, undefined);
  assert.deepEqual(calls, [x.source]);
  local.splice(0, 1, { ...installed, id: "beta" });
  assert.equal((await preview()).rows?.[0].reason, "来源冲突");
});

import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { command, frame, remoteCli, workspaces } from "./server/remote";
const destination = { serverId: "windows", workspaceId: "project" };
function packet(nonce: string, value: unknown) {
  const bytes = gzipSync(JSON.stringify(value));
  return (
    nonce +
    ":" +
    createHash("sha256").update(bytes).digest("hex").toUpperCase() +
    ":" +
    bytes.toString("base64") +
    ":END"
  );
}
test("wrapped ANSI output requires complete verified frame", () => {
  const data = packet("xyz", []);
  assert.deepEqual(
    frame(
      ["\x1b[31m" + data.slice(0, 23), "  " + data.slice(23) + "\x1b[0m"],
      "xyz",
    ),
    [],
  );
  assert.equal(frame([data.slice(1)], "xyz"), undefined);
  assert.equal(frame([data.slice(0, -1)], "xyz"), undefined);
  assert.throws(() => frame([data.slice(0, 28) + data.slice(32)], "xyz"));
  assert.throws(() => frame(["xyz:FAIL"], "xyz"));
  assert.throws(() => command("windows", "xyz", "a/b;dir"));
  assert.equal(
    request.safeParse({ op: "scan", destination, command: "cmd" }).success,
    false,
  );
});
function mock() {
  const events: string[] = [];
  const state = { online: true, broken: false, plugins: [] as unknown[] };
  const hosts = {
    list: async () => ({
      self: { serverId: "mac" },
      hosts: [
        {
          serverId: "windows",
          enabled: true,
          status: state.online ? "online" : "offline",
        },
      ],
    }),
    client: async (id: string) => {
      assert.equal(id, "windows");
      return {
        workspaces: {
          list: async () => ({
            entries: [{ id: "project" }],
            pageInfo: { nextCursor: null },
          }),
        },
        dispose: async () => {
          events.push("dispose");
        },
        terminals: {
          create: async (
            opts: ReturnType<typeof command> & {
              workspaceId: string;
              name: string;
            },
          ) => {
            assert.equal(opts.workspaceId, "project");
            assert.match(opts.command, /WindowsPowerShell/);
            const script = Buffer.from(opts.args.at(-1)!, "base64").toString(
              "utf16le",
            );
            assert.ok(
              script.indexOf("$s.serverId -cne") > 0 &&
                script.indexOf("$s.serverId -cne") <
                  script.indexOf("plugin install"),
            );
            const record = JSON.parse(
              Buffer.from(
                script.match(/FromBase64String\('([^']+)'/)![1],
                "base64",
              ).toString(),
            );
            assert.equal(record.serverId, id);
            assert.ok(opts.name.endsWith(record.nonce));
            events.push(record.source ?? "list");
            if (record.source) state.plugins.push(installed);
            return {
              capture: async () => {
                if (state.broken) throw Error();
                return {
                  lines: [
                    packet(record.nonce, record.source ? true : state.plugins),
                  ],
                };
              },
              kill: async () => {
                events.push("kill");
              },
            };
          },
        },
      };
    },
  } as unknown as Parameters<typeof remoteCli>[0];
  return { hosts, state, events, cli: remoteCli(hosts, destination) };
}
test("remote scan, bound selection, install, verify and cleanup", async () => {
  const { cli, events, hosts } = mock();
  assert.equal((await workspaces(hosts, "windows"))[0].key, "project");
  const run = service(),
    origin = {
      ...cli,
      list: async () => [
        installed,
        {
          ...installed,
          id: "disabled",
          enabled: false,
          installation: undefined,
        },
      ],
    };
  const scan = await run("mac", cli, { op: "scan", destination }, origin);
  assert.deepEqual(
    scan.rows?.map((x) => x.reason),
    ["缺失", "来源已禁用"],
  );
  const input = {
    op: "install",
    destination,
    token: scan.token,
    id: x.id,
    confirm: true,
  };
  assert.ok(
    (
      await run(
        "mac",
        cli,
        { ...input, destination: { ...destination, workspaceId: "other" } },
        origin,
      )
    ).error,
  );
  assert.equal((await run("mac", cli, input, origin)).error, undefined);
  assert.ok((await run("mac", cli, input, origin)).error);
  assert.deepEqual(events, [
    "dispose",
    ...["list", "list", x.source, "list"].flatMap((op) => [
      op,
      "kill",
      "dispose",
    ]),
  ]);
});
test("offline, stale workspace, interrupted capture never fall back", async () => {
  const { cli, hosts, state, events } = mock();
  state.online = false;
  await assert.rejects(cli.list());
  state.online = true;
  await assert.rejects(
    remoteCli(hosts, { ...destination, workspaceId: "gone" }).list(),
  );
  state.broken = true;
  await assert.rejects(cli.list());
  assert.deepEqual(events, ["dispose", "list", "kill", "dispose"]);
});
test("source rechecked before remote write, failed token consumed", async () => {
  const { cli, events } = mock(),
    run = service();
  let enabled = true;
  const origin = { ...cli, list: async () => [{ ...installed, enabled }] };
  const { token } = await run("mac", cli, { op: "scan", destination }, origin);
  const req = { op: "install", token, id: x.id, confirm: true, destination };
  enabled = false;
  assert.ok((await run("mac", cli, req, origin)).error);
  enabled = true;
  assert.ok((await run("mac", cli, req, origin)).error);
  assert.deepEqual(events, ["list", "kill", "dispose"]);
});
test("expired preview cannot trigger a write", async (t) => {
  const { preview, install, calls } = setup();
  const { token } = await preview();
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 601000);
  assert.ok((await install(token)).error);
  assert.deepEqual(calls, []);
});
test("remote skips disabled, other-origin, self and non-running plugins", async () => {
  const { cli, state, events } = mock(),
    run = service();
  for (const existing of [
    { ...installed, enabled: false },
    { ...installed, installation: undefined },
  ]) {
    state.plugins = [existing];
    const origin = {
      ...cli,
      list: async () => [
        installed,
        { ...installed, id: "paseo-plugin-sync", installation: undefined },
        {
          ...installed,
          id: "failed",
          status: "error",
          installation: undefined,
        },
      ],
    };
    const scan = await run("mac", cli, { op: "scan", destination }, origin);
    assert.equal(scan.rows?.length, 3);
    assert.ok(scan.rows?.every((r) => r.reason !== "缺失"));
  }
  assert.ok(!events.includes(x.source));
});
test("source disabled during target refresh prevents terminal dispatch", async () => {
  const { cli, events } = mock(),
    run = service();
  let reads = 0;
  const origin = {
    ...cli,
    list: async () => [{ ...installed, enabled: ++reads < 3 }],
  };
  const { token } = await run("mac", cli, { op: "scan", destination }, origin);
  const result = await run(
    "mac",
    cli,
    { op: "install", destination, token, id: x.id, confirm: true },
    origin,
  );
  assert.ok(result.error);
  assert.equal(reads, 3);
  assert.ok(!events.includes(x.source));
});

test("deployed sources use the host SDK instead of the standalone client", () => {
  const files = ["index.client.tsx", "index.server.ts"];
  for (const dir of ["client", "server", "shared"]) {
    for (const file of readdirSync(dir, {
      recursive: true,
      encoding: "utf8",
    })) {
      if (/\.tsx?$/.test(file)) files.push(`${dir}/${file}`);
    }
  }
  for (const file of files) {
    assert.doesNotMatch(
      readFileSync(file, "utf8"),
      /@getpaseo\/client\b/,
      file,
    );
  }
});

// Test the pinned SDK runtime directly without loading React Native in Node.
import {
  defineTranslations,
  PluginTranslationRuntime,
} from "./node_modules/@getpaseo/plugin/dist/client/translations.js";
import { en, zhCN, rpcKeys } from "./client/resources";
test("live labels, fallback and comparison counts", () => {
  const messages = defineTranslations({ resources: { en, "zh-CN": zhCN } });
  let locale = "en";
  let notify = () => {};
  const runtime = new PluginTranslationRuntime({
    getLocale: () => locale,
    subscribe(fn) {
      notify = fn;
      return () => {};
    },
  });
  const title = messages.message("title");
  let label = runtime.resolve(title);
  runtime.subscribe(() => {
    label = runtime.resolve(title);
  });
  assert.equal(label, "Plugin Sync");
  locale = "zh-CN";
  notify();
  assert.equal(label, "插件同步");
  assert.equal(
    runtime.t(messages, "summary", { total: 3, missing: 1, skipped: 2 }),
    "共 3 项 · 缺失 1 · 跳过 2",
  );
  locale = "fr";
  notify();
  assert.equal(label, "Plugin Sync");
  assert.equal(runtime.t(messages, "retry"), "Retry preview");
  runtime.dispose();
});
test("all RPC statuses and errors have English and Chinese text", () => {
  assert.deepEqual(Object.keys(en), Object.keys(zhCN));
  for (const file of [
    "server/service.ts",
    "index.server.ts",
    "client/sync.tsx",
  ]) {
    for (const [, value] of readFileSync(file, "utf8").matchAll(
      /"([^"\n]*[一-龥][^"\n]*)"/g,
    )) {
      const key = rpcKeys.get(value);
      assert.ok(key, value);
      assert.ok(zhCN[key]);
      assert.doesNotMatch(en[key], /[一-龥]/);
    }
  }
});
