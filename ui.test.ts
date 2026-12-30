import test from "node:test";
import assert from "node:assert/strict";
import {
  clientOnly,
  distinctHosts,
  displayName,
  plan,
  toggle,
} from "./client/plan";
import type { Endpoint } from "./shared/fleet";
const hosts = ["local", "a", "b", "c", "down"].map((serverId) => ({
  serverId,
  local: serverId === "local",
  online: serverId !== "down",
  label: serverId,
  status: serverId === "down" ? "offline" : "online",
}));
const settings = new Map<string, Endpoint>(
  hosts.map(({ serverId }) => [
    serverId,
    { serverId, workspaceId: "w", platform: "linux" },
  ]),
);
test("one-way groups are disjoint and strip local workspace fields", () => {
  assert.deepEqual(
    plan("oneWay", ["a", "b"], ["c", "local"], hosts, settings),
    {
      sources: [settings.get("a"), settings.get("b")],
      targets: [settings.get("c"), { serverId: "local" }],
    },
  );
  assert.equal(plan("oneWay", ["a"], ["a"], hosts, settings), undefined);
  assert.deepEqual(toggle(toggle(["a"], "b"), "a"), ["b"]);
});
test("two-way and group require explicit online remote settings", () => {
  for (const mode of ["group", "pair"] as const) {
    const ids = ["local", "b"];
    const route = plan(mode, ids, [], hosts, settings);
    assert.equal(route?.targets.length, 2);
    assert.deepEqual(route?.sources, route?.targets);
    assert.equal(plan(mode, ids, [], hosts, new Map()), undefined);
    assert.equal(plan(mode, ["local", "down"], [], hosts, settings), undefined);
    assert.equal(plan(mode, ["local"], [], hosts, settings), undefined);
    assert.equal(
      plan(mode, ["a", "b", "c"], [], hosts, settings)?.sources.length,
      mode === "pair" ? undefined : 3,
    );
  }
});
test("client-only hosts omit registered, offline and repeated IDs", () => {
  assert.deepEqual(
    clientOnly(
      ["a", "self", "extra", "down", "extra"].map((serverId) => ({ serverId })),
      hosts,
      "self",
    ),
    [{ serverId: "extra" }],
  );
  assert.deepEqual(
    distinctHosts([{ ...hosts[0], local: false }, ...hosts, ...hosts]),
    hosts,
  );
  assert.equal(displayName("ssh://example.invalid", "safe"), "safe");
});

test("App routes require explicit workspace and platform even on current host", () => {
  const app = hosts.map((h) => ({ ...h, local: false }));
  const config = new Map(settings);
  config.delete("local");
  assert.equal(plan("oneWay", ["local"], ["a"], app, config), undefined);
  config.set("local", { serverId: "local", workspaceId: "w" });
  assert.equal(plan("oneWay", ["local"], ["a"], app, config), undefined);
  assert.deepEqual(plan("oneWay", ["local"], ["a"], app, settings)?.sources, [
    settings.get("local"),
  ]);
});
