import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  realpathSync,
  mkdirSync,
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createHash, randomUUID } from "node:crypto";
import { directCodec } from "./server/direct";
import { command, fleetCli, frame, type Hosts } from "./server/remote";
import { posixCommand, posixPaths } from "./server/posix";

const target = { serverId: "srv", workspaceId: "ws" };
function fixture(platform: "linux" | "macos" | "windows") {
  const events: string[] = [];
  const state = { online: true, broken: false, hang: false };
  const hosts = {
    list: async () => ({
      self: { serverId: "self" },
      hosts: [
        {
          serverId: "srv",
          enabled: true,
          status: state.online ? "online" : "offline",
        },
      ],
    }),
    client: async () => ({
      workspaces: {
        list: async () => ({ entries: [{ id: "ws" }], pageInfo: {} }),
      },
      dispose: async () => events.push("dispose"),
      terminals: {
        create: async (opts: {
          args: string[];
          command: string;
          workspaceId: string;
        }) => {
          assert.equal(opts.workspaceId, "ws");
          let data = opts.args.at(-1)!;
          if (platform === "windows") {
            assert.match(opts.command, /WindowsPowerShell/);
            const script = Buffer.from(data, "base64").toString("utf16le");
            data = script.match(/FromBase64String\('([^']+)'/)![1];
            assert.match(script, /serverId -cne[\s\S]+plugin install/);
          } else {
            assert.equal(opts.command, "/usr/bin/python3");
            assert.deepEqual(opts.args.slice(0, 2), ["-IS", "-c"]);
          }
          const d = JSON.parse(Buffer.from(data, "base64").toString());
          assert.equal(d.serverId, "srv");
          if (platform !== "windows")
            assert.equal(d.os, platform === "macos" ? "darwin" : "linux");
          events.push(d.source ?? "list");
          const b = gzipSync(d.source ? "true" : "[]");
          return {
            kill: async () => events.push("kill"),
            capture: async () => {
              if (state.broken) throw Error();
              if (state.hang) await new Promise(() => {});
              return {
                lines: [
                  d.nonce +
                    ":" +
                    createHash("sha256").update(b).digest("hex").toUpperCase() +
                    ":" +
                    b.toString("base64") +
                    ":END",
                ],
              };
            },
          };
        },
      },
    }),
  } as unknown as Hosts;
  return {
    hosts,
    state,
    events,
    cli: fleetCli(hosts, { ...target, platform }),
  };
}
for (const platform of ["linux", "macos", "windows"] as const) {
  test(
    platform +
      " reads, checks before writing and never retries a broken capture",
    async () => {
      const { cli, state, events } = fixture(platform);
      assert.deepEqual(await cli.list(), []);
      await cli.install("a/b", async () => {
        events.push("check");
      });
      state.broken = true;
      await assert.rejects(cli.install("c/d"));
      assert.deepEqual(events, [
        "list",
        "kill",
        "dispose",
        "check",
        "a/b",
        "kill",
        "dispose",
        "c/d",
        "kill",
        "dispose",
      ]);
    },
  );
}
test("reject invalid inputs, stale selections and offline writes", async () => {
  const { cli, hosts, state, events } = fixture("linux");
  for (const x of [
    "a/b;id",
    "a/b\n",
    "a/../b",
    "a/b@1",
    "https://plugins.paseo.sh/a/b",
    "a//b",
    "a/-b",
    undefined,
  ])
    await assert.rejects(cli.install(x as string));
  assert.throws(() =>
    fleetCli(hosts, { ...target, platform: "linux", command: "ls" } as any),
  );
  assert.throws(() => fleetCli(hosts, { ...target, platform: "sh" } as any));
  await assert.rejects(
    fleetCli(hosts, {
      ...target,
      platform: "linux",
      workspaceId: "old",
    }).list(),
  );
  await assert.rejects(
    cli.install("a/b", async () => {
      state.online = false;
    }),
  );
  await assert.rejects(cli.list());
  assert.deepEqual(events, ["dispose", "dispose"]);
});
test("Linux paths exclude inherited PATH", () => {
  assert.deepEqual(posixPaths("linux", "/home/u"), [
    "/usr/local/bin/paseo",
    "/usr/bin/paseo",
    "/home/u/.local/bin/paseo",
    "/home/u/.npm-global/bin/paseo",
  ]);
});
test(
  "isolated POSIX execution checks daemon, projects registry fields and installs only once",
  { skip: !["linux", "darwin"].includes(process.platform) },
  (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "sync test ")));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(join(dir, "bin"));
    const file = join(dir, "bin", "paseo");
    writeFileSync(
      file,
      `#!/bin/sh
set -e
[ -z "\$NODE_OPTIONS_TEST" ] 2>/dev/null || exit 2
echo "$*" >> "$PASEO_HOME/log"
case "$*" in
"status --json") echo '{"serverId":"srv","localDaemon":"running"}';;
"plugin ls --json") echo '[{"id":"plug","enabled":true,"status":"running","private":"omit","installation":{"identity":{"kind":"npm","registry":{"url":"https://plugins.paseo.sh","id":"a/b"}}},"npm":{"version":"1.2.3"}}]';;
"plugin install plugins.paseo.sh/a/b --json") echo ignored;;
*) exit 2;;
esac
`,
      { mode: 0o700 },
    );
    const nonce = randomUUID();
    function run(id: string, source?: string) {
      const { command, args } = posixCommand(
        process.platform === "darwin" ? "macos" : "linux",
        id,
        nonce,
        source,
      );
      const record = JSON.parse(Buffer.from(args.pop()!, "base64").toString());
      record.paths = [file];
      args.push(Buffer.from(JSON.stringify(record)).toString("base64"));
      args[2] = args[2].replace("time.sleep(12)", "");
      const out = execFileSync(command, args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          PASEO_HOME: dir,
          NODE_OPTIONS_TEST: "bad",
          PATH: dir,
          PYTHONPATH: dir,
        },
      });
      return frame([out], nonce);
    }
    chmodSync(file, 0o722);
    assert.throws(() => run("srv"));
    chmodSync(file, 0o700);
    assert.throws(() => run("wrong", "a/b"));
    const rows = run("srv");
    assert.equal(rows[0].installation.identity.registry.id, "a/b");
    assert.equal(rows[0].installation.currentRevision, "1.2.3");
    assert.equal(rows[0].private, undefined);
    assert.equal(run("srv", "a/b"), true);
    assert.throws(() => run("srv", "a/c"));
    assert.equal(
      readFileSync(join(dir, "log"), "utf8"),
      "status --json\nstatus --json\nplugin ls --json\nstatus --json\nplugin install plugins.paseo.sh/a/b --json\nstatus --json\nplugin install plugins.paseo.sh/a/c --json\n",
    );
  },
);
test("capture timeout kills terminal and disposes client without replay", async () => {
  const { cli, state, events } = fixture("linux");
  state.hang = true;
  await assert.rejects(cli.install("a/b"));
  assert.deepEqual(events, ["a/b", "kill", "dispose"]);
});

test("command records accept only validated identifiers and official sources", () => {
  const nonce = randomUUID();
  for (const build of [
    command,
    posixCommand.bind(null, "linux"),
    posixCommand.bind(null, "macos"),
  ]) {
    assert.throws(() => build("srv;cmd", nonce));
    assert.throws(() => build("srv", "bad"));
    assert.throws(() => build("srv", nonce, "a/b --host"));
    assert.throws(() => build("srv", nonce, { toJSON: () => "a/b" } as any));
  }
  assert.throws(() => posixCommand("other" as any, "srv", nonce));
  const encoded = command("srv", nonce, "a/b").args.at(-1)!;
  const script = Buffer.from(encoded, "base64").toString("utf16le");
  assert.equal(Buffer.from(script, "utf16le").toString("base64"), encoded);
  assert.ok(
    script.includes(
      Buffer.from(
        JSON.stringify({ serverId: "srv", nonce, source: "a/b" }),
      ).toString("base64"),
    ),
  );
  assert.doesNotMatch(
    script,
    /\$env:(ProgramFiles|ProgramW6432|LOCALAPPDATA)/i,
  );
  assert.match(
    script,
    /ReparsePoint[\s\S]*status --json[\s\S]*serverId -cne[\s\S]*plugin install/,
  );
});

test("codec bounds both sizes, verifies bytes and projects only inventory fields", async () => {
  const nonce = randomUUID();
  const decode = (body: string) => directCodec({ op: "decode", nonce, body });
  function body(raw: Buffer) {
    const bytes = gzipSync(raw);
    return (
      createHash("sha256").update(bytes).digest("hex").toUpperCase() +
      ":" +
      bytes.toString("base64")
    );
  }
  const row = {
    id: "example",
    enabled: true,
    status: "private",
    extra: "omit",
  };
  const valid = body(Buffer.from(JSON.stringify([row])));
  assert.deepEqual(await decode(valid), {
    entries: [
      {
        id: "example",
        enabled: true,
        status: "other",
        source: null,
        version: null,
      },
    ],
  });
  for (const bad of [
    "0".repeat(64) + valid.slice(64),
    valid + "=",
    valid + ":END",
    "A".repeat(64) + ":" + "A".repeat(524288),
    body(Buffer.from(" ".repeat(4194304) + "true")),
    body(
      Buffer.concat([
        Buffer.from('[{"id":"example","enabled":true,"status":"'),
        Buffer.of(255),
        Buffer.from('"}]'),
      ]),
    ),
    body(Buffer.from(JSON.stringify([row, row]))),
    body(
      Buffer.from(
        JSON.stringify(
          Array.from({ length: 501 }, (_, i) => ({ ...row, id: "p" + i })),
        ),
      ),
    ),
  ])
    assert.deepEqual(await decode(bad), { error: "invalid" });
});
