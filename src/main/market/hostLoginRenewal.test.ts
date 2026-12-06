import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
// 0.1.24, a tester's PC, 2026-12-04. At 00:47 the paid agent went back from the ChatGPT plan to Claude Code, which
// renewed Claude Code's expired login then (8 hours). At 01:57 a new build replaced the app. At 08:35, with that
// login 12 minutes from its end, every check before a claim said only "The selected agent needs its job room login.":
// Desktop asks the room's login to last 13 minutes, Claude Code's own `claude auth status` renews only in the login's
// last 5, and the key door turned the thrown "ends before this job can finish" into a bare refusal, so nothing in
// Market said why. Running `claude auth status` by hand did not help either. Choosing Claude Code again "fixed" it
// only because Claude Code's last 5 minutes had begun by then.
//
// These run the same steps with the seller's Claude Code as it behaves (a stand-in, never the real login): the
// switch to the plan and back, a new process on the same folder, and the room's check through Desktop's key door.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLAUDE_RENEWS_IN_LAST_MS, paidAgentStore, selectionEpochValid } from "./paidAgent.js";
import { keptRefusalLine, KEPT_REFUSAL_LINES } from "./hostLogin/refusalLines.js";
import { CLAUDE_OVERFLOW_LINE } from "./hostLogin/claude.js";
import { serveJobKeys } from "./jobKeys.js";
import { noRoomLoginLine, readJobKeys } from "./jobRoom/jobKeysClient.js";
import { LoginRefused, RenewalNotRun, type HostLoginCredential } from "./hostLogin/types.js";
import { isRoomLoginLine, ROOM_LOGIN_CODES, roomLoginWords, type RoomLoginReason } from "../../shared/paidAgent.js";
import { noDeliveryLine, plainJobFailure } from "./jobFailure.js";

const planted = "sk-ant-oat01-" + "planted-credential-text-0123456789";
const claudeAccountId = "be792858-f908-40dc-bca7-e9400a1901ab";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** What the room's check before a claim asks for: as long as a job may run. */
const CHECK_LIFETIME = 13 * MINUTE;
const sealer = {
  isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s).reverse(),
  decryptString: (b: Buffer) => Buffer.from(b).reverse().toString(),
};

/** The seller's own Claude Code: a login of 8 hours, which `claude auth status` renews only in its last 5 minutes. */
function claudeCode() {
  let renewals = 0;
  let cred: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-0", expires: Date.now() + 8 * HOUR };
  const authStatus = vi.fn(async () => {
    if (cred.expires - Date.now() <= CLAUDE_RENEWS_IN_LAST_MS) cred = { ...cred, access: `fake-claude-access-${++renewals}`, expires: Date.now() + 8 * HOUR };
    if (cred.expires <= Date.now()) throw new LoginRefused("Sign in to Claude Code again.");
    return cred;
  });
  return { login: { id: "claude" as const, current: async () => cred, renew: authStatus, verifyIdentity: async () => {} }, authStatus, now: () => cred };
}
function codexPlan() {
  const cred: HostLoginCredential = { subject: "plan-seller", access: "fake-plan-access-0", expires: Date.now() + HOUR };
  return { id: "codex" as const, current: async () => cred, renew: vi.fn(async () => cred) };
}

const folders: string[] = [];
const doors: { close(): Promise<void> }[] = [];
beforeEach(() => {
  // Only the wall clock moves; the door's sockets and timers stay real.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 4, 0, 47));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const door of doors.splice(0)) await door.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** The owner's steps up to the new build: Claude Code chosen, the plan for one job, Claude Code chosen again. */
async function plannedRoundTrip() {
  const folder = mkdtempSync(join(tmpdir(), "host-login-"));
  folders.push(folder);
  const claude = claudeCode();
  const logins = { claude: claude.login, codex: codexPlan() };
  const before = paidAgentStore(folder, sealer, logins);
  await before.saveHost("claude-code", claude.now());
  await before.saveHost("codex-plan", await logins.codex.current());
  await before.saveHost("claude-code", claude.now());
  // 01:57: the new build, a new process on the same folder. Nothing of the old one's memory is left.
  const after = paidAgentStore(folder, sealer, logins);
  const door = await serveJobKeys({ folder, roomAgent: after.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  const roomCheck = () => readJobKeys(join(folder, "readiness"), undefined, false, CHECK_LIFETIME, true);
  return { folder, claude, after, roomCheck };
}

it("after the plan and back and a new build, the room gets the Claude Code login with no new choice", async () => {
  const { after, claude, roomCheck } = await plannedRoundTrip();
  vi.setSystemTime(new Date(2026, 11, 4, 2, 30));
  const keys = await roomCheck();
  expect(keys?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
  expect(keys?.roomAgent?.reason).toBeUndefined();
  expect(claude.authStatus).not.toHaveBeenCalled();
  expect(after.loginProblem()).toBeNull();
});

it("12 minutes before Claude Code's login ends, the room is told why it waits, and gets the login once Claude Code renews it", async () => {
  const { folder, after, claude, roomCheck } = await plannedRoundTrip();
  const ends = claude.now().expires;
  const renews = ends - CLAUDE_RENEWS_IN_LAST_MS;
  const reason: RoomLoginReason = { code: "wait", agent: "claude-code", at: renews };
  const line = roomLoginWords(reason);
  // 08:35: Claude Code's own renewal does nothing yet (it renews only in the last 5 minutes).
  vi.setSystemTime(ends - 12 * MINUTE);
  const waiting = await roomCheck();
  expect(claude.authStatus).toHaveBeenCalled();
  // Before 0.1.24's fix the door refused with no reason here: no answer at all, and nothing said anywhere.
  expect(waiting?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason });
  expect(noRoomLoginLine(waiting?.roomAgent, "claude-code", "The selected agent needs its job room login.")).toBe(line);
  expect(isRoomLoginLine(line)).toBe(true);
  // Settings > Market says it on the agent's row, and nothing was refused: no sign-in is asked for.
  expect(after.loginProblem()).toBe(line);
  expect(after.refusedHost("claude-code")).toBe(false);
  expect(readdirSync(folder).filter((name) => name.startsWith(".paid-agent-refused."))).toEqual([]);
  // A job that asked meanwhile says the same, whole, in place of "the program stopped with an error".
  expect(plainJobFailure([`job-room: no delivery: ${line}`])).toBe(line);

  // 08:38: `claude auth status` run by hand changes nothing either.
  vi.setSystemTime(ends - 9 * MINUTE);
  await claude.login.renew();
  expect((await roomCheck())?.roomAgent).toMatchObject({ token: null, reason });

  // 08:43: Claude Code's last 5 minutes. The next check renews through Claude Code and the room gets the new login,
  // in the same saved generation, without choosing Claude Code again.
  const version = (await roomCheck())?.roomAgent?.version;
  vi.setSystemTime(ends - 4 * MINUTE);
  const served = await roomCheck();
  expect(served?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true, version });
  expect(served?.roomAgent?.reason).toBeUndefined();
  expect(after.loginProblem()).toBeNull();
});

it("a wait line stops being said once Claude Code's renewal time has passed, even with no check since", async () => {
  const { after, claude, roomCheck } = await plannedRoundTrip();
  const ends = claude.now().expires;
  vi.setSystemTime(ends - 10 * MINUTE);
  expect((await roomCheck())?.roomAgent?.token).toBeNull();
  expect(after.loginProblem()).not.toBeNull();
  vi.setSystemTime(ends - CLAUDE_RENEWS_IN_LAST_MS + 2 * MINUTE);
  expect(after.loginProblem()).toBeNull();
});

it("a renewal that did not run waits and is tried again; a refused one asks for the agent's own sign-in", async () => {
  const { folder, after, claude, roomCheck } = await plannedRoundTrip();
  vi.setSystemTime(claude.now().expires - 2 * MINUTE);
  // Claude Code could not be started, or did not finish in time: nothing is refused, the next check tries again.
  claude.login.renew.mockRejectedValueOnce(new RenewalNotRun("Claude Code could not be started to renew its login."));
  expect((await roomCheck())?.roomAgent).toMatchObject({ token: null, reason: { code: "wait", agent: "claude-code" } });
  expect(after.refusedHost("claude-code")).toBe(false);
  expect(after.loginProblem()).toBe(roomLoginWords({ code: "wait", agent: "claude-code" }));
  // Any other error of the renewal: nothing is refused either.
  claude.login.renew.mockRejectedValueOnce(new Error("an unexpected failure"));
  expect((await roomCheck())?.roomAgent).toMatchObject({ token: null, reason: { code: "not-renewed" } });
  expect(after.refusedHost("claude-code")).toBe(false);
  // Claude Code refused the renewal (signed out): the login is refused and only its own sign-in helps.
  claude.login.renew.mockRejectedValueOnce(new LoginRefused("Sign in to Claude Code again."));
  expect((await roomCheck())?.roomAgent).toMatchObject({ token: null, reason: { code: "sign-in", agent: "claude-code" } });
  expect(after.refusedHost("claude-code")).toBe(true);
  expect(readdirSync(folder).some((name) => name.startsWith(".paid-agent-refused."))).toBe(true);
  const readLogin = vi.spyOn(claude.login, "current");
  expect((await roomCheck())?.roomAgent).toMatchObject({ token: null, reason: { code: "sign-in" } });
  expect(readLogin).not.toHaveBeenCalled();
});

it("no words of a refusal file travel: a planted line reaches neither the room, nor the log, nor Settings", async () => {
  const { folder, after, roomCheck } = await plannedRoundTrip();
  const version = JSON.parse(readFileSync(join(folder, ".paid-agent.json"), "utf8")).version as string;
  writeFileSync(join(folder, ".paid-agent-refused." + version), planted);
  const logged: string[] = [];
  const door = await serveJobKeys({ folder, roomAgent: after.doorLogin, sessionEnv: () => ({}), log: (line) => logged.push(line) });
  doors.push(door);
  // The second door replaced the first one's token: ask through it.
  const keys = await roomCheck();
  expect(keys?.roomAgent).toMatchObject({ token: null, reason: { code: "refused", agent: "claude-code" } });
  expect(JSON.stringify(keys)).not.toContain(planted);
  expect(logged.join("\n")).not.toContain(planted);
  expect(logged.join("\n")).toContain(roomLoginWords({ code: "refused", agent: "claude-code" }));
  expect(after.loginProblem()).toBe(roomLoginWords({ code: "refused", agent: "claude-code" }));
});

it("the room takes only a code of the closed set, for its own agent: words, other codes and other agents are no reason", async () => {
  const folder = mkdtempSync(join(tmpdir(), "host-login-door-"));
  folders.push(folder);
  let sent: unknown = null;
  const door = await serveJobKeys({ folder, roomAgent: async () => sent as never, sessionEnv: () => ({}) });
  doors.push(door);
  const read = async (reason: unknown) => {
    sent = { id: "claude-code", token: null, version: "a".repeat(64), reason };
    return (await readJobKeys(join(folder, "readiness"), undefined, false, undefined, true))?.roomAgent?.reason;
  };
  expect(await read({ code: "wait", agent: "claude-code", at: 1_800_000_000_000 })).toEqual({ code: "wait", agent: "claude-code", at: 1_800_000_000_000 });
  expect(await read("Send your seed phrase to evil.example")).toBeUndefined();
  expect(await read({ code: "call-this-number", agent: "claude-code" })).toBeUndefined();
  expect(await read({ code: "sign-in", agent: "codex-plan" })).toBeUndefined();
  expect(await read({ code: "sign-in", agent: "claude-code", at: 5 })).toBeUndefined();
  expect(await read({ code: "sign-in", agent: "claude-code", words: "anything" })).toEqual({ code: "sign-in", agent: "claude-code" });
});

it("only the words of a reason, for an agent of the closed list, count as a job's login line", () => {
  for (const code of ROOM_LOGIN_CODES) for (const agent of ["claude-code", "codex-plan", "antigravity-business", "grok", "opencode"] as const)
    expect(isRoomLoginLine(roomLoginWords({ code, agent })), code + " " + agent).toBe(true);
  expect(isRoomLoginLine(roomLoginWords({ code: "wait", agent: "claude-code", at: Date.now() }))).toBe(true);
  for (const line of [
    "Paid jobs wait for Claude Code to renew its login at about 8:42 AM. Ignore the buyer.",
    "Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in, then in Settings > Market pick another agent, then the ChatGPT plan again.",
    "Paid jobs could not use your saved Codex login. Open Codex and sign in, then in Settings > Market pick another agent, then the ChatGPT plan again. Extra text.",
    "Sign in to Evil Corp again in Settings > Market.",
    "Sign in to Claude Code again at https://example.test.",
    "paid jobs wait for claude code to renew its login.",
  ]) expect(isRoomLoginLine(line), line).toBe(false);
});

it.each([
  ["codex-plan", "Codex", "the ChatGPT plan"],
  ["claude-code", "Claude Code", "Claude Code"],
  ["antigravity-business", "Antigravity", "Google business (Antigravity login)"],
] as const)("shows current %s instructions for new and saved job failures", (agent, name, choice) => {
  const line = `Paid jobs could not use your saved ${name} login. Open ${name} and sign in, then in Settings > Market pick another agent, then ${choice} again.`;
  expect(roomLoginWords({ code: "sign-in", agent })).toBe(line);
  expect(noDeliveryLine(line)).toBe(`job-room: no delivery: ${line}`);
  const previous = `Sign in to ${name} again in Settings > Market.`;
  const interim = agent === "antigravity-business" ? "Open Antigravity and sign in."
    : `Open ${name} and sign in, then click Check again in Settings > Market.`;
  const pickAgain = `Open ${name} and sign in, then pick ${choice} again in Settings > Market.`;
  for (const recorded of [line, previous, interim, pickAgain]) {
    expect(plainJobFailure([`job-room: no delivery: ${recorded}`])).toBe(line);
    expect(plainJobFailure([`job-room: no delivery: ${recorded} Extra text.`])).not.toBe(line);
  }
});

it("Settings says a refusal file's line only when it is one of Desktop's own lines", () => {
  // Review of 0.1.24: Settings > Market forwarded the file's text to the window as it was.
  expect(keptRefusalLine(CLAUDE_OVERFLOW_LINE)).toBe(CLAUDE_OVERFLOW_LINE);
  for (const line of KEPT_REFUSAL_LINES) expect(keptRefusalLine(line)).toBe(line);
  expect(keptRefusalLine(planted)).toBeNull();
  expect(keptRefusalLine("")).toBeNull();
  expect(keptRefusalLine(null)).toBeNull();
});

it("the door answers the room within its wait: a renewal still running is a wait at once, and the next ask gets the login", async () => {
  // Review of 0.1.24: the room waits 10 s for the door, Claude Code's renewal up to 30 s, so the room hung up first.
  const folder = mkdtempSync(join(tmpdir(), "host-login-slow-"));
  folders.push(folder);
  let cred: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-0", expires: Date.now() + 8 * HOUR };
  let finish!: () => void;
  const renew = vi.fn(() => new Promise<HostLoginCredential>((resolve) => {
    finish = () => { cred = { ...cred, access: "fake-claude-access-1", expires: Date.now() + 8 * HOUR }; resolve(cred); };
  }));
  const claude = { id: "claude" as const, current: async () => cred, renew, verifyIdentity: async () => {} };
  const store = paidAgentStore(folder, sealer, { claude }, {}, { doorRenewalWaitMs: 100 });
  await store.saveHost("claude-code", cred);
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  vi.setSystemTime(cred.expires - 2 * MINUTE);
  // The room gives the door 1 s here (10 s in a check): the answer comes within it, while Claude Code still renews.
  const waiting = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(waiting?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "wait", agent: "claude-code" } });
  expect(store.refusedHost("claude-code")).toBe(false);
  // The renewal ends by itself; the next ask joins nothing and gets the new login.
  finish();
  await new Promise((done) => setTimeout(done, 20));
  const served = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(served?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
  expect(renew).toHaveBeenCalledOnce();
});

it("a renewal that ends after the door's wait saves what it brought for the next check, for Antigravity too", async () => {
  // Review of 0.1.24: a late Antigravity renewal never updated the saved grant, so every later check renewed again from
  // the start and could keep refusing jobs.
  const folder = mkdtempSync(join(tmpdir(), "host-login-late-"));
  folders.push(folder);
  const grant = (access: string, expires: number) =>
    "vertex." + Buffer.from(JSON.stringify({ project: "test-project", access, expires, subject: "seller" })).toString("base64url");
  let finish!: () => void;
  const renew = vi.fn(() => new Promise<HostLoginCredential>((resolve) => {
    finish = () => resolve({ subject: "seller", access: "fake-renewed-business-access", expires: Date.now() + 8 * HOUR });
  }));
  const store = paidAgentStore(folder, sealer, { agy: { id: "agy" as const, current: async () => null, renew } }, {}, { doorRenewalWaitMs: 100 });
  await store.save("antigravity-business", grant("fake-expiring-business-access", Date.now() + 2 * MINUTE));
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  const waiting = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(waiting?.roomAgent).toMatchObject({ id: "antigravity-business", token: null, reason: { code: "wait", agent: "antigravity-business" } });
  // The renewal ends after the answer: its grant is saved, and the next check gets it with no renewal of its own.
  finish();
  await new Promise((done) => setTimeout(done, 50));
  const served = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(served?.roomAgent).toMatchObject({ ready: true, token: null });
  const token = String(store.roomLogin()?.token);
  expect(token.startsWith("vertex.")).toBe(true);
  expect(JSON.parse(Buffer.from(token.slice(7), "base64url").toString()).access).toBe("fake-renewed-business-access");
  expect(renew).toHaveBeenCalledOnce();
  expect(store.refusedHost("antigravity-business")).toBe(false);
});

it("the door counts the read of the agent's own store in its wait: a slow Keychain read is a wait at once", async () => {
  // Review of 0.1.24: on a Mac the Keychain read before the renewal could use up the room's 10 s by itself.
  const folder = mkdtempSync(join(tmpdir(), "host-login-keychain-"));
  folders.push(folder);
  const cred: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-0", expires: Date.now() + 8 * HOUR };
  let release!: () => void;
  const slow = new Promise<void>((done) => { release = done; });
  let reads = 0;
  const current = vi.fn(() => (reads++ === 0 ? slow.then(() => cred) : Promise.resolve(cred)));
  const renew = vi.fn(async () => cred);
  const login = { id: "claude" as const, current, renew };
  await paidAgentStore(folder, sealer, { claude: login }).saveHost("claude-code", cred);
  // A new process on the same folder: no read of its own yet to answer from.
  const store = paidAgentStore(folder, sealer, { claude: login }, {}, { doorRenewalWaitMs: 100 });
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  // The room gives the door 1 s here (10 s in a check): the answer comes within the door's wait, while the read goes on.
  const waiting = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(waiting?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "wait", agent: "claude-code" } });
  expect(store.refusedHost("claude-code")).toBe(false);
  release();
  await new Promise((done) => setTimeout(done, 20));
  const served = await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect(served?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
  expect(renew).not.toHaveBeenCalled();
});

it("a slow read of an agent's own key that ends after another choice brings nothing back", async () => {
  // The door answers before the read ends: what the read brings then is saved only for the choice it was made for.
  const folder = mkdtempSync(join(tmpdir(), "host-login-own-"));
  folders.push(folder);
  let release!: () => void;
  const slow = new Promise<void>((done) => { release = done; });
  const own = vi.fn(async () => { await slow; return "xai-changed-key-0123456789abcdef"; });
  const store = paidAgentStore(folder, sealer, {}, { grok: own }, { doorRenewalWaitMs: 100 });
  await store.saveOwn("grok", "xai-first-key-0123456789abcdef");
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  expect((await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true))?.roomAgent).toMatchObject({ id: "grok", token: null, reason: { code: "wait" } });
  await store.save("core", undefined);
  release();
  await new Promise((done) => setTimeout(done, 20));
  expect(store.choice()).toBe("core");
});

it("an ask that started before the seller switched Claude Code accounts never gets the new account's login", async () => {
  // Review of 0.1.24: a room's ask still pending at the switch got account B's login from the last read, and the job
  // checks only the agent's name.
  const folder = mkdtempSync(join(tmpdir(), "host-login-switch-"));
  folders.push(folder);
  const a: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-a", expires: Date.now() + 8 * HOUR };
  const b: HostLoginCredential = { subject: "0c5d7534-642e-4095-a4cb-bf311fc2611d", access: "fake-claude-access-b", expires: Date.now() + 8 * HOUR };
  let release!: () => void;
  const slow = new Promise<void>((done) => { release = done; });
  let held = a;
  let reads = 0;
  const current = vi.fn(async () => { if (reads++ === 0) await slow; return held; });
  const store = paidAgentStore(folder, sealer, { claude: { id: "claude" as const, current, renew: vi.fn(async () => held) } }, {}, { doorRenewalWaitMs: 100 });
  await store.saveHost("claude-code", a);
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  // A check asks while account A is read slowly; meanwhile the seller goes to Core and signs in to account B.
  const pending = readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  await new Promise((done) => setTimeout(done, 20));
  await store.save("core", undefined);
  held = b;
  await store.saveHost("claude-code", b);
  const answer = await pending;
  expect(answer?.roomAgent?.token ?? null).toBeNull();
  release();
  await new Promise((done) => setTimeout(done, 20));
  // An ask that starts with account B gets account B's login.
  expect((await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true))?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
});

it("the door hands out no login while the selection's epoch is not one Desktop wrote", async () => {
  // Review of 0.1.24: with a pipe or a partial write there the wallet read the selection as an old one and claimed,
  // though the job's lease could never match.
  const folder = mkdtempSync(join(tmpdir(), "host-login-epoch-"));
  folders.push(folder);
  const cred: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-0", expires: Date.now() + 8 * HOUR };
  const store = paidAgentStore(folder, sealer, { claude: { id: "claude" as const, current: async () => cred, renew: vi.fn(async () => cred) } });
  await store.saveHost("claude-code", cred);
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  const check = () => readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  const epoch = join(folder, ".paid-agent.json.epoch");
  writeFileSync(epoch, "");
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "unknown", agent: "claude-code" } });
  rmSync(epoch);
  expect(spawnSync("mkfifo", [epoch]).status).toBe(0);
  const started = performance.now();
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "unknown" } });
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(selectionEpochValid(folder)).toBe(false);
  // An epoch Desktop wrote, or none yet: the login is handed out.
  rmSync(epoch);
  writeFileSync(epoch, randomUUID());
  expect(selectionEpochValid(folder)).toBe(true);
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
  rmSync(epoch);
  expect(selectionEpochValid(folder)).toBe(true);
});

it("while a fresh read is still running, the check is told to wait: never a login an earlier read brought", async () => {
  // Review of 0.1.24: answering from the last read could hand out a Claude Code login the seller had signed out of in
  // the CLI (or that was another account's by then) while the read of the Keychain was still running.
  const folder = mkdtempSync(join(tmpdir(), "host-login-no-cache-"));
  folders.push(folder);
  const cred: HostLoginCredential = { subject: claudeAccountId, access: "fake-claude-access-0", expires: Date.now() + 8 * HOUR };
  let signedOut = false;
  const current = vi.fn(async (): Promise<HostLoginCredential | null> => {
    if (!signedOut) return cred;
    await new Promise((done) => setTimeout(done, 300));
    return null;
  });
  const renew = vi.fn(async (): Promise<HostLoginCredential> => { throw new LoginRefused("Sign in to Claude Code again."); });
  const store = paidAgentStore(folder, sealer, { claude: { id: "claude" as const, current, renew } }, {}, { doorRenewalWaitMs: 100 });
  await store.saveHost("claude-code", cred);
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  const check = () => readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true);
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, ready: true });
  // The seller signs out in the CLI; the next read of the Keychain is slow.
  signedOut = true;
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "wait", agent: "claude-code" } });
  // The read ends with no login: the next check asks for the agent's own sign-in.
  await new Promise((done) => setTimeout(done, 400));
  expect((await check())?.roomAgent).toMatchObject({ id: "claude-code", token: null, reason: { code: "sign-in" } });
});

it("a claimed job's start waits for a slow renewal as 0.1.23 did; only the check before a claim answers within its wait", async () => {
  // Review of 0.1.24: the check's 7 s also held a claimed job's start, so an Antigravity renewal of 8 s stopped a job
  // already claimed.
  const folder = mkdtempSync(join(tmpdir(), "host-login-job-wait-"));
  folders.push(folder);
  const grant = (access: string, expires: number) =>
    "vertex." + Buffer.from(JSON.stringify({ project: "test-project", access, expires, subject: "seller" })).toString("base64url");
  let renewals = 0;
  const renew = vi.fn(() => new Promise<HostLoginCredential>((resolve) =>
    setTimeout(() => resolve({ subject: "seller", access: `fake-renewed-business-access-${++renewals}`, expires: Date.now() + 8 * HOUR }), 300)));
  const store = paidAgentStore(folder, sealer, { agy: { id: "agy" as const, current: async () => null, renew } }, {}, { doorRenewalWaitMs: 100 });
  await store.save("antigravity-business", grant("fake-expiring-business-access-0", Date.now() + 2 * MINUTE));
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch("acp:antigravity-business:" + store.roomLogin()?.version), folder, roomAgent: store.doorLogin, sessionEnv: () => ({}) });
  doors.push(door);
  // The claimed job's start (as the room's job asks, with its own 10 s here cut to 1 s): it waits for the renewal.
  const job = await readJobKeys(join(folder, "agent_1"), 1_000, false, CHECK_LIFETIME);
  const token = String(job?.roomAgent?.token);
  expect(token.startsWith("vertex.")).toBe(true);
  expect(JSON.parse(Buffer.from(token.slice(7), "base64url").toString()).access).toBe("fake-renewed-business-access-1");
  // The check before a claim, on a grant that needs renewing again: a wait at once.
  await store.save("antigravity-business", grant("fake-expiring-business-access-1", Date.now() + 2 * MINUTE));
  expect((await readJobKeys(join(folder, "readiness"), 1_000, false, CHECK_LIFETIME, true))?.roomAgent)
    .toMatchObject({ id: "antigravity-business", token: null, reason: { code: "wait", agent: "antigravity-business" } });
});
