// One seller paired with a remote room. Pairing is per seller: only that
// seller's publishing, funding approvals and claims wait on the peer, and only
// its jobs go to the peer. Every other seller keeps this computer's own room.
import { readFileSync } from "node:fs";
import { roomPair, type RoomPair } from "./pairedRoom.js";
import type { EarnExecutorConfig } from "./marketHost.js";

export type PairedSeller = RoomPair & { readonly seller: string };

/** The paired seller in `file`, or null when there is none or the file is unusable. */
export function readPairedSeller(file: string | null): PairedSeller | null {
  if (file === null) return null;
  try {
    const pair = roomPair.parse(JSON.parse(readFileSync(file, "utf8")));
    return pair.seller === undefined ? null : (pair as PairedSeller);
  } catch {
    return null;
  }
}

/** How the paired seller's jobs run: through the peer, with its readiness check. */
export function pairedExecutorConfig(node: string, program: string, profile: string, pairingId?: string): EarnExecutorConfig {
  const identity = pairingId ? ["pair:" + pairingId] : [];
  return {
    jobRoom: true,
    isolatedJobRoom: true,
    mode: "sandboxed",
    envAllowlist: [],
    argv: [node, program, "peer-job", profile, ...identity, "{task}", "{servicePin}", "{jobDeadline}", "{pay}", "{outbox}", "{files}", "{requestSource}", "{prompt}"],
    readiness: { argv: [node, program, "peer-ready", profile, ...identity], timeoutMs: 100_000 },
    timeoutMs: 15 * 60_000,
  };
}

/**
 * Check the peer before a money step only when the step belongs to the paired
 * seller. With no known agent, only a step that names the paired pin waits.
 * Throws when the peer is offline or the step names another version.
 */
export async function verifyPairedSeller(
  pair: PairedSeller | null,
  agentId: string | undefined,
  pin: string | undefined,
  call: (pair: PairedSeller) => Promise<unknown>,
): Promise<void> {
  if (pair === null) return;
  if (agentId === undefined ? pin !== pair.pin : agentId !== pair.seller) return;
  if (pin !== undefined && pin !== pair.pin) throw new Error("The selected service changed.");
  await call(pair);
}
