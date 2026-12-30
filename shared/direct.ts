import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { item } from "./sync";

// Only the framed payload crosses the RPC boundary, never the terminal transcript.
export const directInput = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("nonce") }),
  z.strictObject({
    op: z.literal("decode"),
    nonce: z.uuid(),
    body: z
      .string()
      .max(524288)
      .regex(/^[A-F0-9]{64}:[A-Za-z0-9+/]+={0,2}$/),
  }),
]);
const entry = item.extend({ status: z.enum(["running", "other"]) });
export const directOutput = z.union([
  z.strictObject({ nonce: z.uuid() }),
  z.strictObject({ entries: z.array(entry).max(500) }),
  z.strictObject({ installed: z.literal(true) }),
  z.strictObject({ error: z.literal("invalid") }),
]);
export type Entry = z.infer<typeof entry>;
export type DirectInput = z.infer<typeof directInput>;
export type DirectOutput = z.infer<typeof directOutput>;
export const direct = defineRpc({
  name: "direct.codec",
  input: directInput,
  output: directOutput,
});
