import { randomUUID } from "node:crypto";
import { decodeBody } from "./remote";
import { inventory } from "./service";
import { directInput, type DirectOutput } from "../shared/direct";

export async function directCodec(input: unknown): Promise<DirectOutput> {
  try {
    const q = directInput.parse(input);
    if (q.op === "nonce") return { nonce: randomUUID() };
    const result = decodeBody(q.body);
    if (result === true) return { installed: true };
    return {
      entries: inventory(result).map((p) => ({
        ...p,
        status: p.status === "running" ? "running" : "other",
      })),
    };
  } catch {
    return { error: "invalid" };
  }
}
