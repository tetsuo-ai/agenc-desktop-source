// Connected by the trusted job host. The guest can request work and hand back
// deliverables. Wallets, signing authority and caller-selected scopes stay out.
import { randomBytes } from "node:crypto";
import { runInRoom, type Room } from "./room.js";
import type { ExportedFile } from "./files.js";

export interface PrivateRoomInput {
  /** B's host-made `JOBPRIVATE1` disk (jobExchange.ts `privateRoomInbox`), handed to QEMU and VZ unchanged. */
  image: Uint8Array;
  expected: { room: string; manifest: string; version: number };
  acknowledge(line: string): Promise<void>;
}

export interface RoomConversation {
  send(message: { id: string; kind: "question"; parent: null; body: string }): Promise<void>;
  roomTurnState(): Promise<"parked" | "expired" | "ready">;
}

/** Message scope, parties and deadline come from B's signed job session. */
export async function askRoomBuyer(session: RoomConversation, body: string) {
  if (!body.trim() || body.length > 8000) throw new Error("Enter one question of up to 8000 characters.");
  if (await session.roomTurnState() !== "ready") throw new Error("This job cannot ask another question.");
  await session.send({ id: randomBytes(16).toString("hex"), kind: "question", parent: null, body });
}

export interface JobRoomHooks {
  conversation?: RoomConversation;
  privateInput?: PrivateRoomInput;
  /** B checks the latest agreement and protects the returned bytes. */
  delivery?(answer: string, exported: string): Promise<
    { repairs: readonly string[] } | { files: ExportedFile[]; protectedPointer?: string }
  >;
  /** G's createChildRoomHooks on an opted-in, live production grant. */
  child?: { request(input: unknown): Promise<{ phase: string; purchaseKey: string; cutoff: number }>; resume(): Promise<boolean> };
  /** F's durable job events. */
  event?(phase: "working" | "delivered" | "waiting"): Promise<void>;
}

/** The trusted host binds B's createPrivateJobRoomHooks to its authenticated
 * session, room ID and the buyer's approved processing mode. */
export interface ExchangeRoom {
  /** `processing` is the room's own description of the model and tools it boots with
   * (processing.ts): pass it to createPrivateJobRoomHooks, which refuses a bundle approved for other words. */
  open(processing: string): Promise<JobRoomHooks>;
}

/** A private job cannot start a model until the privileged guest verifies the
 * same read-only manifest it will mount on every command. */
export async function prepareExchangeRoom(exchange: ExchangeRoom, room: Room, processing: string, signal?: AbortSignal): Promise<JobRoomHooks> {
  const hooks = await exchange.open(processing);
  if (!hooks.privateInput || !hooks.delivery) throw new Error("Waiting for the approved private handoff.");
  const result = await runInRoom({ ...room, privateInput: hooks.privateInput }, "true", 15, [], signal);
  if (result.failure || result.exitCode !== 0 || !result.importReceipt) throw new Error("Waiting for verified room import.");
  return hooks;
}

/** The desktop host constructs these from the confirmed parent claim. It may
 * supply G's createChildRoomHooks only for the seller's enabled dependency. */
export function composeRoomHooks(exchange: JobRoomHooks | undefined, child: JobRoomHooks["child"], event: JobRoomHooks["event"]): JobRoomHooks {
  return { ...exchange, ...(child && { child }), ...(event && { event }) };
}
