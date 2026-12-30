import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { destination, item } from "./sync";
const key = destination.shape.serverId;
export const platform = z.enum(["windows", "macos", "linux"]);
// Local endpoint needs only serverId. Remote endpoints require both fields.
export const endpoint = z.strictObject({
  serverId: key,
  workspaceId: key.optional(),
  platform: platform.optional(),
});
const group = z.array(endpoint).min(1).max(32);
export const fleetRequest = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("hosts") }),
  z.strictObject({ op: z.literal("spaces"), serverId: key }),
  // Use the same group on both sides for bidirectional or all-to-all.
  z.strictObject({ op: z.literal("preview"), sources: group, targets: group }),
  z.strictObject({
    op: z.literal("start"),
    token: z.uuid(),
    actionIds: z.array(z.uuid()).min(1).max(500),
    confirm: z.literal(true),
  }),
  z.strictObject({ op: z.literal("jobs") }),
  z.strictObject({ op: z.literal("cancel"), jobId: z.uuid() }),
]);
const host = z.object({
  serverId: z.string().nullable(),
  label: z.string(),
  local: z.boolean(),
  online: z.boolean(),
  status: z.string(),
});
const row = item.extend({
  from: key,
  to: key,
  actionId: z.uuid().nullable(),
  reason: z.enum([
    "missing",
    "existing",
    "disabled",
    "target_disabled",
    "unofficial",
    "self",
    "conflict",
    "inactive",
  ]),
});
const step = row.extend({
  status: z.enum([
    "queued",
    "checking",
    "installing",
    "verified",
    "changed",
    "unavailable",
    "unverified",
    "cancelled",
  ]),
});
const job = z.object({
  jobId: z.uuid(),
  createdAt: z.number(),
  status: z.enum([
    "running",
    "cancelling",
    "cancelled",
    "completed",
    "partial",
  ]),
  steps: z.array(step),
});
export const fleetResult = z.object({
  hosts: z.array(host).optional(),
  spaces: z.array(z.object({ key, label: z.string() })).optional(),
  rows: z.array(row).optional(),
  token: z.uuid().optional(),
  expiresAt: z.number().optional(),
  jobs: z.array(job).optional(),
  job: job.optional(),
  error: z
    .enum([
      "invalid",
      "unavailable",
      "expired",
      "busy",
      "too_large",
      "unsupported",
    ])
    .optional(),
  serverId: key.optional(),
});
export type Platform = z.infer<typeof platform>;
export type Endpoint = z.infer<typeof endpoint>;
export type FleetHost = z.infer<typeof host>;
export type FleetRow = z.infer<typeof row>;
export type FleetStep = z.infer<typeof step>;
export type FleetJob = z.infer<typeof job>;
export type FleetRequest = z.infer<typeof fleetRequest>;
export type FleetResult = z.infer<typeof fleetResult>;
export const fleet = defineRpc({
  name: "fleet.run",
  input: fleetRequest,
  output: fleetResult,
});
