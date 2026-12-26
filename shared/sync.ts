import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
export const id = z
  .string()
  .max(128)
  .regex(/^[a-z][a-z0-9-]*$/);
export const item = z.strictObject({
  id,
  enabled: z.boolean(),
  version: z
    .string()
    .max(80)
    .regex(
      /^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64}|\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?)$/,
    )
    .nullable(),
  source: z
    .string()
    .max(160)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .nullable(),
});
export type Item = z.infer<typeof item>;
export const manifest = z
  .strictObject({ format: z.literal(1), plugins: z.array(item).max(500) })
  .refine(({ plugins: p }) => new Set(p.map((x) => x.id)).size === p.length);
const key = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[a-zA-Z0-9_.:-]+$/);
const choice = z.object({ key, label: z.string() });
export const destination = z.strictObject({ serverId: key, workspaceId: key });
export type Destination = z.infer<typeof destination>;
export const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("hosts") }),
  z.strictObject({ op: z.literal("spaces"), serverId: key }),
  z.strictObject({ op: z.literal("scan"), destination }),
  z.strictObject({ op: z.literal("export") }),
  z.strictObject({ op: z.literal("preview"), text: z.string().max(250000) }),
  z.strictObject({
    op: z.literal("install"),
    destination: destination.optional(),
    token: z.uuid(),
    id,
    confirm: z.literal(true),
  }),
]);
export const result = z.object({
  choices: z.array(choice).optional(),
  target: z.string(),
  text: z.string().optional(),
  token: z.string().optional(),
  rows: z.array(item.extend({ reason: z.string() })).optional(),
  error: z.string().optional(),
});
export type Result = z.infer<typeof result>;
export const sync = defineRpc({
  name: "sync.run",
  input: request,
  output: result,
});
