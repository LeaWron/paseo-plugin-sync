import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { fleetService } from "./server/fleet";
import {
  fleetResult,
  type Endpoint,
  type FleetJob,
  type FleetResult,
} from "./shared/fleet";
function plugin(id: string, source = "team/" + id) {
  return {
    id,
    status: "running",
    enabled: true,
    npm: { version: "1.0.0" },
    installation: {
      identity: {
        kind: "npm",
        registry: { url: "https://plugins.paseo.sh", id: source },
      },
    },
  };
}
const local = { serverId: "local" },
  a = { serverId: "a", platform: "linux", workspaceId: "wa" } as const,
  b = { serverId: "b", platform: "windows", workspaceId: "wb" } as const;
function setup() {
  const data: Record<string, ReturnType<typeof plugin>[]> = {
    local: [],
    a: [plugin("alpha")],
    b: [plugin("beta")],
  };
  const offline = new Set<string>(),
    unknown = new Set<string>(),
    writes: string[] = [],
    notices: FleetJob[] = [];
  function access({ serverId: id }: Endpoint) {
    return {
      async list() {
        if (offline.has(id)) throw Error();
        return data[id];
      },
      async install(source: string, guard: () => Promise<void>) {
        await guard();
        writes.push(id + ":" + source);
        if (unknown.has(id)) throw Error();
        data[id].push(plugin(source.split("/")[1]));
      },
    };
  }
  const svc = fleetService(
    () => access,
    async (j) => notices.push(j),
  );
  async function rpc(q: unknown, owner = "owner", manager = "local") {
    return fleetResult.parse(await svc.execute(owner, manager, q, access));
  }
  const preview = (
    sources: Endpoint[] = [a, b],
    targets: Endpoint[] = [local],
  ) => rpc({ op: "preview", sources, targets });
  const start = (p: FleetResult) => ({
    op: "start",
    confirm: true,
    token: p.token,
    actionIds: p.rows!.flatMap((x) => (x.actionId ? [x.actionId] : [])),
  });
  const jobs = async () => {
    await tick();
    return (await rpc({ op: "jobs" })).jobs!;
  };
  return {
    data,
    offline,
    unknown,
    writes,
    notices,
    preview,
    rpc,
    start,
    jobs,
    svc,
  };
}
test("all-to-all union deduplicates, verifies, and preserves snapshots", async () => {
  const t = setup(),
    group = [local, a, b];
  const p = await t.preview(group, group);
  assert.equal(p.rows?.length, 6);
  const q = t.start(p);
  assert.equal(q.actionIds.length, 4);
  const first = await t.rpc(q);
  assert.equal(first.job?.status, "running");
  assert.equal(t.writes.length, 0);
  assert.equal((await t.jobs())[0].status, "completed");
  assert.equal(first.job?.steps[0].status, "queued");
  assert.equal(t.notices.length, 1);
  assert.equal(t.start(await t.preview(group, group)).actionIds.length, 0);
});
test("conflicts, disabled, self, spoofed registry and inactive plugins cannot be selected", async () => {
  const t = setup();
  t.data.a.push(
    plugin("alias", "team/beta"),
    plugin("paseo-plugin-sync"),
    { ...plugin("off"), enabled: false },
    { ...plugin("bad"), status: "failed" },
    plugin("fake"),
  );
  t.data.a.at(-1)!.installation.identity.registry.url += ".invalid";
  t.data.b.push(plugin("alpha", "other/alpha"));
  const p = await t.preview();
  assert.deepEqual(t.start(p).actionIds, []);
  assert.deepEqual(
    new Set(p.rows!.map((x) => x.reason)),
    new Set(["conflict", "self", "disabled", "inactive", "unofficial"]),
  );
});
test("one-time selection bound to owner, manager and exact action", async () => {
  const t = setup(),
    q = t.start(await t.preview());
  for (const bad of [
    { source: "x/y" },
    { command: "ls" },
    { confirm: false },
    { actionIds: [q.actionIds[0], q.actionIds[0]] },
  ])
    assert.equal((await t.rpc({ ...q, ...bad })).error, "invalid");
  assert.equal((await t.rpc(q, "other")).error, "expired");
  assert.equal((await t.rpc(q, "owner", "wrong")).error, "expired");
  await t.rpc({ ...q, actionIds: q.actionIds.slice(1) });
  assert.equal((await t.rpc(q)).error, "expired");
  await t.jobs();
  assert.deepEqual(t.writes, ["local:team/beta"]);
  assert.deepEqual((await t.rpc({ op: "jobs" }, "other")).jobs, []);
});
test("source drift and target drift skip writes", async () => {
  const t = setup(),
    q = t.start(await t.preview());
  t.data.a[0].enabled = false;
  t.data.local.push(plugin("beta"));
  await t.rpc(q);
  assert.deepEqual(
    (await t.jobs())[0].steps.map((s) => s.status),
    ["changed", "changed"],
  );
  assert.deepEqual(t.writes, []);
});
test("offline or uncertain targets require fresh preview, other targets continue", async () => {
  for (const mode of ["offline", "unknown"] as const) {
    const t = setup();
    t.data.a.push(plugin("gamma"));
    const q = t.start(await t.preview([a], [b, local]));
    t[mode].add("b");
    await t.rpc(q);
    const j = (await t.jobs())[0];
    assert.deepEqual(
      j.steps.map((s) => s.status),
      [
        mode === "offline" ? "unavailable" : "unverified",
        "unavailable",
        "verified",
        "verified",
      ],
    );
    t[mode].clear();
    await tick();
    assert.equal(t.writes.length, mode === "offline" ? 2 : 3);
    assert.equal((await t.rpc(q)).error, "expired");
  }
});
test("cancel and invalid endpoint selections", async () => {
  const t = setup();
  assert.equal((await t.preview([{ serverId: "a" }])).error, "invalid");
  assert.equal(
    (await t.preview([a], [{ ...a, workspaceId: "other" }])).error,
    "invalid",
  );
  const j = (await t.rpc(t.start(await t.preview()))).job!;
  await t.rpc({ op: "cancel", jobId: j.jobId });
  assert.equal((await t.jobs())[0].status, "cancelled");
  assert.deepEqual(t.writes, []);
});

test("expired previews require fresh approval", async (t) => {
  const f = setup(),
    p = await f.preview();
  t.mock.method(Date, "now", () => p.expiresAt!);
  assert.equal((await f.rpc(f.start(p))).error, "expired");
  assert.deepEqual(f.writes, []);
});

test("background checks do not retain the caller API", async () => {
  const f = setup(),
    q = f.start(await f.preview());
  const result = await f.svc.execute("owner", "local", q, () => {
    throw Error("disposed");
  });
  assert.equal(result.job?.status, "running");
  assert.equal((await f.jobs())[0].status, "completed");
});

test("directory includes local, disabled and offline hosts without connection details", async () => {
  const { default: contribute } = await import("./index.server");
  type Handler = (q: unknown, context: unknown) => Promise<FleetResult>;
  const handlers = new Map<string, Handler>();
  const stop = contribute({
    handle({ name }: { name: string }, fn: Handler) {
      handlers.set(name, fn);
    },
  } as unknown as Parameters<typeof contribute>[0]);
  const hosts = [
    { serverId: "a", label: "A", enabled: false, status: "online" },
    { serverId: null, label: "B", enabled: true, status: "offline" },
    { serverId: "c", label: "C", enabled: true, status: "online" },
  ];
  const context = {
    account: { id: "owner" },
    paseo: { hosts: { list: async () => ({ self: local, hosts }) } },
  };
  const result = await handlers.get("fleet.run")!({ op: "hosts" }, context);
  assert.deepEqual(
    result.hosts?.map((h) => [h.serverId, h.local, h.online]),
    [
      ["local", true, true],
      ["a", false, false],
      [null, false, false],
      ["c", false, true],
    ],
  );
  stop();
});

test("start rechecks expiry and single use after asynchronous authorization", async (t) => {
  const f = setup(),
    p = await f.preview(),
    q = f.start(p);
  const denied = () => {
    throw Error();
  };
  const start = () =>
    f.svc.execute("owner", "local", q, denied, async () => denied);
  const results = await Promise.all([start(), start()]);
  assert.equal(results.filter((r) => r.job).length, 1);
  assert.equal(results.filter((r) => r.error === "expired").length, 1);
  await f.jobs();
  const next = await f.preview();
  const result = await f.svc.execute(
    "owner",
    "local",
    f.start(next),
    denied,
    async () => {
      t.mock.method(Date, "now", () => next.expiresAt!);
      return denied;
    },
  );
  assert.equal(result.error, "expired");
});

test("cancel during source checks avoids further reads and releases gate", async () => {
  const f = setup(),
    q = f.start(await f.preview());
  let reads = 0;
  const result = await f.svc.execute(
    "owner",
    "local",
    q,
    () => {
      throw Error();
    },
    async () => () => ({
      async list() {
        reads++;
        await f.rpc({ op: "cancel", jobId: result.job!.jobId });
        return [];
      },
      async install(_, guard) {
        await guard();
        f.writes.push("unexpected");
      },
    }),
  );
  assert.equal((await f.jobs())[0].status, "cancelled");
  assert.equal(reads, 1);
  assert.deepEqual(f.writes, []);
  assert.ok((await f.rpc(f.start(await f.preview()))).job);
  await f.jobs();
});

test("RPC denies low privilege local install and checks remote terminal permission before use", async () => {
  const { default: contribute } = await import("./index.server");
  type Handler = (input: unknown, ctx: unknown) => Promise<FleetResult>;
  const handlers = new Map<string, Handler>();
  let clients = 0,
    terminals = 0;
  const hosts = {
    list: async () => ({
      self: local,
      hosts: [
        {
          ...a,
          registrationId: "reg",
          connectedAt: "now",
          permissions: ["daemon.read"],
          enabled: true,
          status: "online",
        },
      ],
    }),
    client: async () => {
      clients++;
      return {
        dispose: async () => {},
        terminals: {
          create: async () => {
            terminals++;
          },
        },
      };
    },
  };
  const stop = contribute({
    handle({ name }: { name: string }, fn: Handler) {
      handlers.set(name, fn);
    },
  } as unknown as Parameters<typeof contribute>[0]);
  const ctx = {
    account: { id: "owner", permissions: ["daemon.read"] },
    paseo: { hosts },
  };
  const preview = { op: "preview", sources: [a], targets: [local] };
  const rpc = handlers.get("fleet.run")!;
  assert.equal((await rpc(preview, ctx)).error, "unavailable");
  assert.equal(clients, 0);
  assert.match(
    (
      await handlers.get("sync.run")!(
        { op: "install", token: crypto.randomUUID(), id: "alpha" },
        ctx,
      )
    ).error!,
    /无法验证/,
  );
  ctx.account.permissions.push("hub.execute");
  assert.equal((await rpc(preview, ctx)).error, "unavailable");
  ctx.account.permissions.push("workspace.write");
  assert.equal((await rpc(preview, ctx)).error, "unavailable");
  assert.equal(clients, 0);
  assert.equal(terminals, 0);
  stop();
});

test("RPC background binds authenticated host link and workspace, recovers across clients", async () => {
  const { default: contribute } = await import("./index.server");
  const { gzipSync } = await import("node:zlib");
  const { createHash } = await import("node:crypto");
  const target = { ...b, platform: "linux" };
  for (const mode of [
    "ok",
    "identity",
    "scope",
    "permission",
    "reconnect",
    "revoked",
    "caller",
  ]) {
    type Handler = (input: unknown, ctx: unknown) => Promise<FleetResult>;
    let rpc!: Handler,
      starting = false,
      writes = 0;
    function hosts(background: boolean) {
      return {
        list: async () => ({
          self: local,
          hosts: [a, target].map((e) => ({
            ...e,
            registrationId:
              background && mode === "identity" ? "other" : e.serverId,
            connectedAt: background && mode === "reconnect" ? "later" : "now",
            permissions:
              (mode === "permission" || (background && mode === "revoked")) &&
              e.serverId === "b"
                ? ["workspace.write"]
                : ["workspace.write", "daemon.manage"],
            enabled: true,
            status: "online",
          })),
        }),
        client: async (id: string) => ({
          workspaces: {
            list: async () => ({
              entries:
                starting && mode === "scope" && !background && id === "b"
                  ? []
                  : [{ id: "w" + id }],
              pageInfo: {},
            }),
          },
          dispose: async () => {},
          terminals: {
            create: async ({ args }: { args: string[] }) => {
              const d = JSON.parse(
                Buffer.from(args.at(-1)!, "base64").toString(),
              );
              if (d.source) writes++;
              const bytes = gzipSync(
                JSON.stringify(
                  d.source
                    ? true
                    : id === "a" || writes
                      ? [plugin("alpha")]
                      : [],
                ),
              );
              return {
                kill: async () => {},
                capture: async () => ({
                  lines: [
                    d.nonce +
                      ":" +
                      createHash("sha256")
                        .update(bytes)
                        .digest("hex")
                        .toUpperCase() +
                      ":" +
                      bytes.toString("base64") +
                      ":END",
                  ],
                }),
              };
            },
          },
        }),
      };
    }
    const stop = contribute({
      paseo: { hosts: hosts(true) },
      handle({ name }: { name: string }, fn: Handler) {
        if (name === "fleet.run") rpc = fn;
      },
    } as unknown as Parameters<typeof contribute>[0]);
    const ctx = () => ({
      account: {
        id: "owner",
        permissions: [
          "hub.execute",
          "workspace.write",
          ...(mode === "caller" ? [] : ["daemon.manage"]),
        ],
      },
      paseo: { hosts: hosts(false) },
    });
    const p = await rpc(
      { op: "preview", sources: [a], targets: [target] },
      ctx(),
    );
    starting = true;
    const q = {
      op: "start",
      token: p.token,
      actionIds: [p.rows![0].actionId],
      confirm: true,
    };
    const result = await rpc(q, ctx());
    if (mode === "scope" || mode === "permission" || mode === "caller")
      assert.equal(result.error, "unavailable");
    else {
      assert.ok(result.job);
      await tick();
      const j = (await rpc({ op: "jobs" }, ctx())).jobs![0];
      assert.equal(j.status, mode === "ok" ? "completed" : "partial");
    }
    assert.equal(writes, mode === "ok" ? 1 : 0);
    assert.equal((await rpc(q, ctx())).error, "expired");
    stop();
  }
});

test("offline source does not block healthy peers or change approved origins", async () => {
  const f = setup();
  f.data.local.push(plugin("gamma"));
  const nodes = [a, b, local];
  const q = f.start(await f.preview(nodes, nodes));
  f.offline.add("b");
  await f.rpc(q);
  const [job] = await f.jobs();
  assert.equal(job.status, "partial");
  assert.equal(job.steps.length, 6);
  for (const step of job.steps)
    assert.equal(
      step.status,
      [step.from, step.to].includes("b") ? "unavailable" : "verified",
    );
  assert.deepEqual(f.writes, ["a:team/gamma", "local:team/alpha"]);
  assert.equal((await f.rpc(q)).error, "expired");
});

test("offline peer cannot hide new conflicts on another source", async () => {
  const f = setup();
  f.data.c = [];
  const q = f.start(await f.preview([a, b, { ...a, serverId: "c" }], [local]));
  f.offline.add("b");
  f.data.c.push(plugin("alpha", "other/alpha"));
  await f.rpc(q);
  assert.deepEqual(
    (await f.jobs())[0].steps.map((x) => x.status),
    ["changed", "unavailable"],
  );
  assert.deepEqual(f.writes, []);
});
