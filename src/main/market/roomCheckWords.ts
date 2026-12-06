// What Market says for a result the room's check before a claim kept (`readRoomCheck`, `readRoomCheckFailure`): only
// words made here, from a closed set. A login reason is kept as its code and said in Market's own words
// (`roomLoginWords`); one of the room's own fixed sentences is said as it is; anything else, such as a file another
// program left or text that is no sentence of the room's, is said as the general line. Review of 0.1.24: a planted
// file of the room's check reached Settings, Home and Open jobs word for word.
// It imports nothing of the room's programs (the renderer's typecheck reaches this file through marketHost.ts): the
// sentences of Codex's checks and of `paidJobKeyProblem` are copied here, and roomCheckSaid.test.ts holds them equal.
import { CODEX_PLAN_UNAVAILABLE, readRoomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import { managedSettingsLine, managedSettingsRoot } from "./jobRoom/managedSettings.js";
import { roomCheckText } from "./roomNotReady.js";

/** Codex's checks' fixed sentences (`CODEX_CHECK_FAILURES` in connected/codex/responses.ts). */
export const CODEX_CHECK_SENTENCES: readonly string[] = [
  "Codex could not verify this key.",
  "Codex could not verify access to the plan model.",
  "The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.",
];
/** `paidJobKeyProblem`'s two sentences (jobRoom/job.ts). */
export const KEY_PROBLEM_SENTENCES: readonly string[] = [
  "Desktop's key door did not answer, and a paid job runs only on the seller's own API key",
  "the seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market",
];

/** The general line, for a check that kept no sentence of the room's. */
export const ROOM_CHECK_UNKNOWN = "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";

/** The room check's own fixed sentences for people (`jobRoom/main.ts`), as Market says them (`roomCheckText`). */
const ROOM_SENTENCES: ReadonlySet<string> = new Set([
  CODEX_PLAN_UNAVAILABLE,
  "Install AgenC Core or choose a connected agent in Settings > Market.",
  "Install AgenC Core before taking jobs.",
  "This job needs Core's service or private file tools.",
  "The selected agent needs its job room login.",
  "Codex could not verify this login.",
  "Update the wallet before using this room agent.",
  "This model exceeds the claim token limit.",
  "The provider could not verify this login and model.",
  ...CODEX_CHECK_SENTENCES,
  ...KEY_PROBLEM_SENTENCES,
].map(roomCheckText));

/** Market's words for one kept line, from the closed set; the general line for anything else. */
export function roomCheckWords(kept: string): string {
  const login = readRoomLoginRecord(kept);
  // A wait whose renewal time has passed is said without its time: the next check gets the renewed login.
  if (login !== null) return roomLoginWords(login.at !== undefined && login.at <= Date.now() ? { code: login.code, agent: login.agent } : login);
  const text = roomCheckText(kept);
  return ROOM_SENTENCES.has(text) || text === roomCheckText(managedSettingsLine(managedSettingsRoot())) ? text : ROOM_CHECK_UNKNOWN;
}
