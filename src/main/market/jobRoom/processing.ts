/**
 * What processes a buyer's private files in this computer's job room: the
 * model the seller approved for its private jobs and the exact tool list the
 * job's session gets. The person writes the model beside the agent's room
 * (`<room>.processing.json`, like its doors); the room reads it on every boot.
 *
 * The text a buyer approves (`processingText`) is made from the same values
 * the room then boots with: the session is created with that provider and
 * model, and its tool list is that list. A private job whose actual tools or
 * model would differ does not start, and B's private bundle commits to the
 * text, so a changed room cannot import files approved for another one.
 */

import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import type { JobDoors } from "./doors.js";

export interface RoomProcessing {
  readonly provider: string;
  readonly model: string;
}

/** Core's tool the private session uses for blocking questions to the buyer (B's conversation). */
export const ASK_BUYER_TOOL = "mcp.jobroom.ask_buyer";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,99}$/;

export function processingFile(roomDir: string): string {
  return `${roomDir}.processing.json`;
}

export function parseProcessing(text: string): RoomProcessing | null {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (!value || typeof value !== "object" || Object.keys(value).sort().join() !== "model,provider,version" || value.version !== 1 ||
        typeof value.provider !== "string" || typeof value.model !== "string" || !NAME.test(value.provider) || !NAME.test(value.model)) return null;
    return { provider: value.provider, model: value.model };
  } catch {
    return null;
  }
}

export function processingJson(processing: RoomProcessing): string {
  return JSON.stringify({ version: 1, provider: processing.provider, model: processing.model }) + "\n";
}

export async function readProcessing(roomDir: string): Promise<RoomProcessing | null> {
  return parseProcessing(await readFile(processingFile(roomDir), "utf8").catch(() => ""));
}
export function readProcessingSync(roomDir: string): RoomProcessing | null {
  try { return parseProcessing(readFileSync(processingFile(roomDir), "utf8")); } catch { return null; }
}

/** The tools a private job's session gets: the room's own, and the buyer question. Nothing else. */
export function privateSessionTools(roomTools: readonly string[]): string[] {
  return [...roomTools, ASK_BUYER_TOOL];
}

/** The exact words a buyer approves, at most 512 characters (the wallet's limit). */
export function processingText(processing: RoomProcessing, tools: readonly string[]): string {
  const text = `AgenC job room v1. Model: ${processing.model} from ${processing.provider}. Tools: ${tools.join(", ")}. ` +
    "No network and none of the seller's files.";
  if (text.length > 512) throw new RangeError("The room's processing description is too long.");
  return text;
}

/** Same doors, same text: what the main process shows and what the room enforces come from one function. */
export function roomProcessingText(processing: RoomProcessing | null, doors: JobDoors, roomTools: (doors: JobDoors) => string[]): string | null {
  return processing === null ? null : processingText(processing, privateSessionTools(roomTools(doors)));
}
