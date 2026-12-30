// What Market says for a result the room's check before a claim kept (`readRoomCheck`, `readRoomCheckFailure`): only
// words made here, from a closed set. A login reason is kept as its code and said in Market's own words
// (`roomLoginWords`); one of the room's own fixed sentences is said as it is; anything else, such as a file another
// program left or text that is no sentence of the room's, is said as the general line. Review of 0.1.24: a planted
// file of the room's check reached Settings, Home and Open jobs word for word.
// It imports nothing of the room's programs (the renderer's typecheck reaches this file through marketHost.ts): the
// sentences of Codex's checks and of `paidJobKeyProblem` are copied here, and roomCheckSaid.test.ts holds them equal.
import { homedir } from "node:os";
import { cleanFailureLine, redactForLog } from "../logRedaction.js";
import { CHOOSE_MODEL_AGAIN, CODEX_PLAN_UNAVAILABLE, isRoomLoginLine, LOGIN_LACKS_MODEL, readRoomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import { managedSettingsLine, managedSettingsRoot } from "./jobRoom/managedSettings.js";
import { roomCheckText } from "./roomNotReady.js";

/** Codex's checks' fixed sentences (`CODEX_CHECK_FAILURES` in connected/codex/responses.ts). */
export const CODEX_CHECK_SENTENCES: readonly string[] = [
  "Codex could not verify this key.",
  "Codex could not verify access to the plan model.",
  "The ChatGPT plan does not offer the model chosen for paid jobs. Choose another model or agent in Settings > Market.",
  "The ChatGPT plan does not offer the chosen model at this effort. Choose another effort in Settings > Market.",
  // What a check of an earlier version kept, when a plan listed none of the models it could use.
  "The ChatGPT plan does not offer a model AgenC can use for paid jobs. Choose another agent in Settings > Market.",
];
/** `paidJobKeyProblem`'s two sentences (jobRoom/job.ts). */
export const KEY_PROBLEM_SENTENCES: readonly string[] = [
  "Desktop's key door did not answer, and a paid job runs only on the seller's own API key",
  "the seller has no API key for AgenC's paid jobs: add one in Settings > Providers, or connect an agent in Settings > Market",
];

/** The general line, for a check that kept no sentence of the room's. */
export const ROOM_CHECK_UNKNOWN = "The job room did not pass its check, so no paid job was taken. Open Settings > Market and try again, or restart AgenC.";

/** What a check says, and a choice in Settings, where Market is too old for the agent chosen for paid jobs. */
export const ROOM_NEEDS_UPDATE = "This agent's room needs a Market update. Market updates itself when paid jobs are idle.";
/** The same reason as earlier versions wrote it: a check they kept can still be read after an update. */
const EARLIER_SENTENCES: ReadonlyMap<string, string> = new Map([
  ["Update the wallet before using this room agent.", ROOM_NEEDS_UPDATE],
  ["Update Market before using this room agent.", ROOM_NEEDS_UPDATE],
].map(([earlier, now]) => [roomCheckText(earlier!), roomCheckText(now!)]));

/** The room check's own fixed sentences for people (`jobRoom/main.ts`), as Market says them (`roomCheckText`). */
const ROOM_SENTENCES: ReadonlySet<string> = new Set([
  "The job room could not reach Desktop.",
  CODEX_PLAN_UNAVAILABLE,
  "Install AgenC Core or choose a connected agent in Settings > Market.",
  "Install AgenC Core before taking jobs.",
  "This job needs Core's service or private file tools.",
  "The selected agent needs its job room login.",
  "Codex could not verify this login.",
  ROOM_NEEDS_UPDATE,
  "This model exceeds the claim token limit.",
  "The provider could not verify this login and model.",
  CHOOSE_MODEL_AGAIN,
  LOGIN_LACKS_MODEL,
  ...CODEX_CHECK_SENTENCES,
  ...KEY_PROBLEM_SENTENCES,
].map(roomCheckText));

/** Market's words for one kept line, from the closed set; the general line for anything else. */
export function roomCheckWords(kept: string): string {
  const login = readRoomLoginRecord(kept);
  // A wait whose renewal time has passed is said without its time: the next check gets the renewed login.
  if (login !== null) return roomLoginWords(login.at !== undefined && login.at <= Date.now() ? { code: login.code, agent: login.agent } : login);
  const text = EARLIER_SENTENCES.get(roomCheckText(kept)) ?? roomCheckText(kept);
  return isProbeSentence(text) || ROOM_SENTENCES.has(text) || text === roomCheckText(managedSettingsLine(managedSettingsRoot())) ? text : ROOM_CHECK_UNKNOWN;
}

/** A self-test that was stopped because it took too long. */
export const SELF_TEST_UNFINISHED = "The job room self-test ran out of time. Check the room and retry.";
export const SELF_TEST_FAILED = "The job room failed its self-test. The app log has the reason.";

// Only these sentences can travel from a machine's diagnostic to a saved check or job failure.
const START_ERRORS = new Map([
  ["EACCES", "The job room was denied access to a file (EACCES)."],
  ["EPERM", "This computer refused to start the job room (EPERM)."],
  ["ENOENT", "A file the job room needs is missing (ENOENT)."],
  ["ENOMEM", "The job room ran out of memory (ENOMEM)."],
  ["ENOSPC", "The job room ran out of disk space (ENOSPC)."],
  ["EMFILE", "The job room has too many files open (EMFILE)."],
]);
const PROBLEMS = new Map([
  ["the test script ended with code", "The job room stopped while running its checks."],
  ["no-job-disk", "The job room could not find its work disk."],
  ["no-command-disk", "The job room could not find its command disk."],
  ["job-disk-did-not-format", "The job room could not format its work disk."],
  ["job-disk-did-not-mount", "The job room could not open its work disk."],
  ["the machine stopped without a result", "The job room stopped without a result."],
  ["the machine could not start", "The job room could not start its virtual machine."],
  ["the room lost its connection to AgenC", "The job room lost its connection to AgenC."],
  ["a secret of this computer's came out of the room", "The job room failed its privacy check."],
  ["something outside the room was changed", "The job room changed a file outside the room."],
  ["this user cannot use hardware virtualization (/dev/kvm)", "The job room cannot use hardware virtualization."],
  ["There is not enough free disk space for the job room", "There is not enough free disk space for the job room."],
]);
const IMAGE_PROBLEM = "The job room files are missing or could not be verified.";
const CHECKS = new Map<string, string>();
for (const [ids, name] of [
  ["host-file host-home host-ssh host-keychains host-agenc host-app-data", "file isolation"],
  ["host-secret host-process administrator terminal", "privacy"],
  ["network-card internet dns local-network vsock", "network isolation"],
  ["write-system raw-disks write-disks", "disk isolation"],
  ["work-write work-kept tmp-kept", "work folder"],
  ["process-started process-kept", "process"],
  ["python", "Python"],
] as const) {
  for (const id of ids.split(" ")) CHECKS.set(id, "The job room failed its " + name + " check.");
}
const PROBE_SENTENCES = new Set([
  SELF_TEST_FAILED, IMAGE_PROBLEM, ...PROBLEMS.values(), ...START_ERRORS.values(), ...CHECKS.values(),
  "The job room did not start in time.", "The room check ran out of time.",
  "This Mac does not let apps run virtual machines.", "The job room needs macOS 13 or later.",
  "The job room needs a Mac with at least 8 GB of memory.",
  "The job room is not built for this Mac's processor.",
  "This is the Intel version of AgenC on a Mac with Apple silicon: the job room needs the Apple silicon version.",
  "This Mac has no sandbox-exec, which the job room's second wall needs.",
  "The job room's virtual machine program is not the build this app was made with.",
  "The job room's files are in a folder whose name has a comma or a quote in it.",
  "This build does not include the job room's virtual machine program.",
]);

export const isProbeSentence = (line: string): boolean => PROBE_SENTENCES.has(line);

function knownReason(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) return;
  if (isRoomLoginLine(value)) return value;
  const words = roomCheckWords(value);
  if (words !== ROOM_CHECK_UNKNOWN) return words;
  const code = /^(?:Error: )?([A-Z]+)(?:$|: )/.exec(value)?.[1];
  if (code) return START_ERRORS.get(code);
  if (value.startsWith("no system files in ")) return IMAGE_PROBLEM;
  if (value.startsWith("the test script ended with code ")) return PROBLEMS.get("the test script ended with code");
  // A machine's last line or a path can follow the reason. Never copy it.
  return PROBLEMS.get(value) ?? PROBLEMS.get(value.split(/ \(|: /, 1)[0]!);
}

type CheckReport = { readonly failure?: unknown; readonly said?: unknown; readonly checks?: unknown; readonly invalidImage?: unknown };

/** A reason from the room's report. A probe that never ran also has missing answers for every check. */
export function selfTestWords(report: CheckReport): string {
  if (report.invalidImage === true) return IMAGE_PROBLEM;
  const reason = knownReason(report.failure) ?? knownReason(report.said);
  if (reason) return reason;
  if (!report.failure && Array.isArray(report.checks)) {
    for (const check of report.checks) {
      const why = check?.ok === false && CHECKS.get(check.id);
      if (why) return why;
    }
  }
  return SELF_TEST_FAILED;
}

/** Only a self-test can supply diagnostic text. Shorten paths and redact before cutting through a possible key. */
export function selfTestDetail(line: string): string {
  const home = homedir();
  const text = home.length > 1 ? line.replaceAll(home, "~") : line;
  const homes = /(?:[A-Z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\s"']+(?:(?: +[^\\/\s"':~]+)+(?=[\\/]))?/gi;
  return cleanFailureLine(redactForLog(text).replace(homes, "~"));
}

/** The program prints a report even on exit 1. A launcher may fail before it can write one. */
export function selfTestFailure(error: unknown): { readonly said: string; readonly why: string } {
  const { killed, code, stdout, stderr } = (error ?? {}) as { killed?: unknown; code?: unknown; stdout?: unknown; stderr?: unknown };
  if (killed === true) return { said: SELF_TEST_UNFINISHED, why: "it took too long and was stopped" };
  let report: CheckReport | null = null;
  try { report = JSON.parse(String(stdout).trim().split("\n").at(-1)!); } catch { /* No report. */ }
  if (report) {
    const said = selfTestWords(report);
    if (said !== SELF_TEST_FAILED) return { said, why: said };
  }
  const last = typeof stderr === "string" || Buffer.isBuffer(stderr) ? String(stderr).trim().split(/[\r\n]/).at(-1)?.trim() : undefined;
  if (!report) {
    const reason = knownReason(last);
    if (reason) return { said: reason, why: reason };
    const start = typeof code === "string" && START_ERRORS.get(code);
    if (start) return { said: start, why: start };
    if (!last && typeof code === "number" && Number.isInteger(code) && code >= 0 && code <= 255) {
      const said = `The job room self-test exited with code ${code} without a report.`;
      return { said, why: said };
    }
  }

  // Never include stdout itself, a command line, or any of the other report fields.
  const failed = Array.isArray(report?.checks) ? report.checks
    .filter(check => check?.ok === false && typeof check.id === "string").map(check => check.id) : [];
  // The app's own room sends the original failure on stderr and only fixed words in the report.
  const forwarded = report?.failure === SELF_TEST_FAILED;
  const details = [
    forwarded ? last : typeof report?.failure === "string" && report.failure,
    failed.length && "Failed checks: " + failed.join(", "),
    !forwarded && last,
  ].filter(Boolean);
  const detail = selfTestDetail(details.join(". "));
  return { said: SELF_TEST_FAILED, why: detail ? SELF_TEST_FAILED + " " + detail : SELF_TEST_FAILED };
}
