import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { directSession } from "./client/direct";
import { directCodec } from "./server/direct";
import { command, posixCommand } from "./shared/directCommands";
import { command as windows } from "./server/remote";
import { posixCommand as posix } from "./server/posix";

test("portable templates are byte identical for list and install", () => {
  const n = randomUUID();
  for (const source of [undefined, "publisher/example", "a/b", "ab/c"]) {
    assert.deepEqual(command("srv", n, source), windows("srv", n, source));
    for (const os of ["linux", "macos"] as const)
      assert.deepEqual(
        posixCommand(os, "srv", n, source),
        posix(os, "srv", n, source),
      );
  }
  assert.throws(() => command("srv", n, "x/y;echo"));
  assert.throws(() => posixCommand("linux", "srv", n, "https://example.org"));
});
function plugin(id: string) {
  return {
    id,
    enabled: true,
    status: "running",
    npm: { version: "1.0.0" },
    installation: {
      identity: {
        kind: "npm",
        registry: { url: "https://plugins.paseo.sh", id: "org/" + id },
      },
    },
  };
}
const node = (serverId: string) => ({
  serverId,
  platform: "linux",
  workspaceId: "w",
});
const request = { op: "preview", sources: [node("a")], targets: [node("b")] };
function fixture() {
  const hosts = ["a", "b"].map((serverId) => ({
    serverId,
    label: serverId,
    status: "online",
  }));
  const state = {
    third: [plugin("three")],
    src: [plugin("one"), plugin("two")],
    dst: [] as ReturnType<typeof plugin>[],
    permissions: ["workspace.write", "daemon.manage"],
    account: "first",
    created: 0,
    killed: 0,
    writes: [] as string[],
    lose: false,
    hang: false,
    bad: false,
    delay: undefined as Promise<void> | undefined,
  };
  const borrow = (id: string) => ({
    access: {
      status: async () => ({
        currentAccount: { id: state.account, permissions: state.permissions },
      }),
    },
    workspaces: {
      list: async () => ({ entries: [{ id: "w" }], pageInfo: {} }),
    },
    terminals: {
      create: async (opts: { args: string[]; workspaceId: string }) => {
        const d = JSON.parse(
          Buffer.from(opts.args.at(-1)!, "base64").toString(),
        );
        assert.equal(d.serverId, id);
        assert.equal(opts.workspaceId, "w");
        state.created++;
        if (state.delay) await state.delay;
        if (d.source) {
          assert.ok(["a", "b", "c"].includes(id));
          state.writes.push(d.source);
          (id === "a" ? state.src : id === "c" ? state.third : state.dst).push(
            plugin(d.source.split("/")[1]),
          );
        }
        return {
          kill: async () => {
            state.killed++;
          },
          capture: async () => {
            if (state.hang) return new Promise<never>(() => {});
            if (d.source && state.lose) throw Error();
            const bytes = gzipSync(
              JSON.stringify(
                d.source
                  ? true
                  : id === "a"
                    ? state.src
                    : id === "c"
                      ? state.third
                      : state.dst,
              ),
            );
            const hash = state.bad
              ? "A".repeat(64)
              : createHash("sha256").update(bytes).digest("hex").toUpperCase();
            return {
              lines: [
                "unrelated output",
                d.nonce + ":" + hash + ":" + bytes.toString("base64") + ":END",
              ],
            };
          },
        };
      },
    },
  });
  const session = directSession(
    () => hosts,
    borrow as unknown as Parameters<typeof directSession>[1],
    directCodec,
  );
  const call = session.execute;
  async function prepare() {
    const { token, rows } = await call(request);
    assert.ok(token && rows);
    return {
      op: "start",
      token,
      actionIds: rows.map((r) => r.actionId).filter(Boolean),
      confirm: true,
    };
  }
  async function finish() {
    for (let i = 0; i < 50; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      const job = (await call({ op: "jobs" })).jobs![0];
      if (!["running", "cancelling"].includes(job.status)) {
        assert.equal(state.created, state.killed);
        return job;
      }
    }
    throw Error("job stalled");
  }
  return { session, state, call, prepare, finish, hosts };
}
test("workspace required even for manager, explicit immutable selection, single use", async () => {
  const { call, state, prepare, finish } = fixture();
  assert.ok((await call({ op: "hosts" })).hosts!.every((x) => !x.local));
  assert.equal(
    (await call({ op: "spaces", serverId: "a" })).spaces![0].key,
    "w",
  );
  assert.equal(
    (await call({ ...request, sources: [{ serverId: "a" }] })).error,
    "invalid",
  );
  assert.equal(
    (
      await call({
        ...request,
        sources: [{ ...node("a"), workspaceId: "missing" }],
      })
    ).error,
    "unavailable",
  );
  assert.equal(state.created, 0);
  const q = await prepare();
  for (const bad of [
    { confirm: false },
    { actionIds: [randomUUID()] },
    { actionIds: [...q.actionIds, ...q.actionIds] },
    { command: "echo" },
  ])
    assert.equal((await call({ ...q, ...bad })).error, "invalid");
  assert.deepEqual(state.writes, []);
  const start = await call({ ...q, actionIds: q.actionIds.slice(0, 1) });
  start.job!.steps[0].source = "org/other";
  assert.equal((await finish()).status, "completed");
  assert.deepEqual(state.writes, ["org/one"]);
  assert.equal((await call(q)).error, "expired");
});
test("revoke, replace and source drift", async () => {
  const { session, state, call, prepare, finish } = fixture();
  const q = await prepare();
  session.revoke();
  assert.equal((await call(q)).error, "expired");
  const old = await prepare(),
    fresh = await prepare();
  assert.equal((await call(old)).error, "expired");
  state.src[0].npm.version = "2.0.0";
  state.dst.push(plugin("two"));
  await call(fresh);
  assert.deepEqual(
    (await finish()).steps.map((x) => x.status),
    ["changed", "changed"],
  );
  assert.deepEqual(state.writes, []);
});
test("untrusted registry, self and corrupt frames", async () => {
  const { state, call } = fixture();
  state.src[0].installation.identity.registry.url += ".invalid";
  state.src[1] = plugin("paseo-plugin-sync");
  assert.deepEqual(
    (await call(request)).rows!.map((x) => x.actionId),
    [null, null],
  );
  state.bad = true;
  assert.equal((await call(request)).error, "unavailable");
  assert.equal(state.killed, state.created);
});
test("unknown write result blocks destination without retry", async () => {
  const { state, call, prepare, finish } = fixture();
  state.lose = true;
  await call(await prepare());
  assert.deepEqual(
    (await finish()).steps.map((x) => x.status),
    ["unverified", "unavailable"],
  );
  assert.deepEqual(state.writes, ["org/one"]);
});
test("cancel and dispose interrupt capture and clean up", async () => {
  const { session, state, call, prepare, finish } = fixture();
  const q = await prepare();
  state.hang = true;
  const { job } = await call(q);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.created, state.killed + 1);
  await call({ op: "cancel", jobId: job!.jobId });
  assert.equal((await finish()).status, "cancelled");
  const pending = call(request);
  await new Promise((resolve) => setImmediate(resolve));
  session.dispose();
  assert.equal((await pending).error, "unavailable");
  assert.equal(state.created, state.killed);
  assert.deepEqual(state.writes, []);
  assert.equal((await call(request)).error, "invalid");
});
test("expired, malformed replacement and offline target fail closed", async (t) => {
  const { prepare, call, state, hosts, finish } = fixture();
  const first = await prepare();
  await call({ op: "preview" });
  assert.equal((await call(first)).error, "expired");
  const second = await prepare();
  const future = Date.now() + 300001;
  const clock = t.mock.method(Date, "now", () => future);
  assert.equal((await call(second)).error, "expired");
  clock.mock.restore();
  const third = await prepare();
  hosts[1].status = "offline";
  await call(third);
  assert.equal((await finish()).status, "partial");
  assert.deepEqual(state.writes, []);
});
test("late-created terminal is killed after revocation", async () => {
  const { session, state, call } = fixture();
  let release!: () => void;
  state.delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = call(request);
  await new Promise((resolve) => setImmediate(resolve));
  session.revoke();
  assert.equal((await pending).error, "unavailable");
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.created, 1);
  assert.equal(state.killed, 1);
});

test("account change after preview cannot send an install", async () => {
  const { state, prepare, call, finish } = fixture();
  const start = await prepare();
  state.account = "second";
  await call(start);
  assert.equal((await finish()).status, "partial");
  assert.deepEqual(state.writes, []);
});

test("foreground requires workspace access and checks manage before write", async () => {
  const { state, call, prepare, finish } = fixture();
  state.permissions = [];
  assert.equal((await call(request)).error, "unavailable");
  assert.equal(state.created, 0);
  state.permissions = ["workspace.write"];
  await call(await prepare());
  assert.equal((await finish()).status, "partial");
  assert.deepEqual(state.writes, []);
});

test("leaving a running foreground job closes its terminal and drops queued writes", async () => {
  const { session, state, call, prepare } = fixture();
  const start = await prepare();
  state.hang = true;
  await call(start);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.created, state.killed + 1);
  session.dispose();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(state.created, state.killed);
  assert.deepEqual(state.writes, []);
  assert.equal((await call(start)).error, "invalid");
});

test("offline peer skips only its own fleet actions", async () => {
  const { hosts, state, call, finish } = fixture();
  hosts.push({ serverId: "c", label: "c", status: "online" });
  state.dst.push(state.src.pop()!);
  const nodes = hosts.map((h) => node(h.serverId));
  const { token, rows } = await call({
    op: "preview",
    sources: nodes,
    targets: nodes,
  });
  hosts[1].status = "offline";
  const start = {
    op: "start",
    confirm: true,
    token,
    actionIds: rows!.map((r) => r.actionId).filter(Boolean),
  };
  await call(start);
  const job = await finish();
  assert.equal(job.status, "partial");
  assert.equal(job.steps.length, 6);
  for (const step of job.steps)
    assert.equal(
      step.status,
      [step.from, step.to].includes("b") ? "unavailable" : "verified",
    );
  assert.deepEqual(state.writes, ["org/three", "org/one"]);
  assert.equal((await call(start)).error, "expired");
});
