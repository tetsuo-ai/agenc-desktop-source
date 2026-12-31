import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, writeFile, rm, symlink, lstat } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inspect, SendRefused, start, type Setup } from "./process.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

let root: string;
let setup: Setup;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
beforeEach(async () => {
  root = await mkdtemp(join(process.cwd(), "messages-test-"));
  await writeFile(join(root, "arc"), "fixture", { mode: 0o700 });
  await writeFile(join(root, "relay.txt"), "test", { mode: 0o600 });
  const pins = { arc: hash("fixture"), descriptor: hash("test") };
  setup = { path: root, home: join(root, "private-messages", pins.descriptor), pins, directAllowed: ()=>true };
});
afterEach(async () => {
  spawn.mockReset();
  vi.useRealTimers();
  await rm(root, { force: true, recursive: true });
});

async function helper(create = false, route: import("./process.js").Route = "direct") {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null, signalCode: null, kill: vi.fn(),
  });
  const writes: string[] = [];
  child.stdin.on("data", (chunk: Buffer) => writes.push(chunk.toString()));
  const abort = new AbortController();
  const event = vi.fn();
  const spawned = new Promise<void>((resolve) => {
    spawn.mockImplementationOnce(() => {
      resolve();
      return child;
    });
  });
  const session = start(setup, "test input", create, abort.signal, event, route);
  await spawned;
  const reply = (value: unknown) => child.stdout.write(JSON.stringify(value) + "\n");
  function ready() {
    reply({ event: "ready", profile: "inbox", version: "0.1.0" });
    return session;
  }
  return { child, ready, session, event, writes, reply, abort };
}

it("uses private pipes and matches split UTF-8 replies by ID without forwarding diagnostics", async () => {
  const p = await helper();
  const session = await p.ready();
  expect(spawn).toHaveBeenCalledWith(
    join(root, "arc"),
    ["--profiles", setup.home, "--passphrase-file", "/dev/stdin", "--profile", "inbox", "session"],
    { cwd: setup.home, env: { HOME: setup.home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" }, stdio: "pipe", shell: false },
  );
  expect(p.writes[0]).toBe("test input\n");
  const a = session.call("settings");
  const b = session.call("status");
  p.reply({ event: "status", status: "waiting", error: { text: "diagnostic" } });
  p.reply({ id: 2, error: { detail: "diagnostic" } });
  const bytes = Buffer.from(JSON.stringify({ id: 1, result: "é" }) + "\n");
  p.child.stdout.write(bytes.subarray(0, -4));
  p.child.stdout.write(bytes.subarray(-4));
  await expect(a).resolves.toBe("é");
  await expect(b).rejects.toThrow("No confirmation");
  expect(p.event.mock.calls).toEqual([["status"]]);
  p.abort.abort();
  expect(p.child.kill).toHaveBeenCalledWith("SIGKILL");
});

it.each(["exit", "end", "stdin", "stdout", "closed", "malformed", "abort"])(
  "ends pending requests immediately and ignores trailing replies on %s", async (failure) => {
    const p = await helper();
    const session = await p.ready();
    const pending = session.call("send", { chat: 2, text: "test" });
    if (failure === "exit") p.child.emit("exit", 1);
    if (failure === "end") p.child.stdout.emit("end");
    if (failure === "stdin" || failure === "stdout") p.child[failure].emit("error", new Error("diagnostic"));
    if (failure === "closed") p.reply({ event: "status", status: "closed" });
    if (failure === "malformed") p.reply({ id: 1, result: {}, error: {} });
    if (failure === "abort") p.abort.abort();
    p.reply({ id: 1, result: { message: 9 } });
    p.child.emit("close", 1);
    await expect(pending).rejects.toThrow("No confirmation");
    await expect(session.call("status")).rejects.toThrow("No confirmation");
    expect(p.writes).toHaveLength(2);
    expect(p.event.mock.calls).toEqual([["closed"]]);
  },
);

it("does not wait for a close event or start a session after aborted creation", async () => {
  const p = await helper(true);
  p.abort.abort();
  await expect(p.session).rejects.toThrow("Could not create");
  p.child.emit("close", 0);
  expect(spawn).toHaveBeenCalledOnce();
});

it("terminates a stalled request without retry", async () => {
  const p = await helper();
  const session = await p.ready();
  vi.useFakeTimers();
  const pending = session.call("send");
  vi.advanceTimersByTime(30000);
  await expect(pending).rejects.toThrow("No confirmation");
  expect(p.writes).toHaveLength(2);
  expect(p.child.kill).toHaveBeenCalledOnce();
});

it("requires the pinned profile before accepting requests", async () => {
  const p = await helper();
  p.reply({ event: "ready", profile: "different" });
  await expect(p.session).rejects.toThrow("Could not unlock");
  expect(p.event).not.toHaveBeenCalled();
});

it("does not create profile contents through a linked parent", async () => {
  const target = join(root, "fixture-target");
  await mkdir(target, { mode: 0o700 });
  await symlink(target, join(root, "private-messages"), "dir");
  await expect(inspect(setup)).rejects.toThrow("private");
  await expect(lstat(join(target, setup.pins.descriptor))).rejects.toMatchObject({ code: "ENOENT" });
  expect(spawn).not.toHaveBeenCalled();
});

it("reports the pinned SDK's uncertain busy signup without retrying an account action", async () => {
  const p = await helper();
  const session = await p.ready();
  const signup = session.call("create_account");
  p.reply({id:1,error:{code:"TIMED_OUT",retry:"unknown",
    detail:"the relay is too busy now, and it is not certain whether it was done"}});
  await expect(signup).rejects.toThrow("Too many new accounts");
  expect(p.writes).toHaveLength(2);
  const timeout = session.call("create_account");
  p.reply({id:2,error:{code:"TIMED_OUT",retry:"unknown",detail:"untrusted reason"}});
  await expect(timeout).rejects.toThrow("No confirmation");
  p.abort.abort();
});

it("says plainly that a lookup found nobody, and that a lookup can be repeated", async () => {
  const p = await helper();
  const session = await p.ready();
  const ask = async (method: "find_person" | "look_up" | "open_chat", error: unknown) => {
    const answer = session.call(method, {}).then(() => "", (e: Error) => e.message);
    const { id } = JSON.parse(p.writes.at(-1)!);
    p.reply({ id, error });
    return answer;
  };
  const nobody = { code: "NOT_FOUND", detail: "the relay shows nobody called kira", retry: "never" };
  for (const method of ["find_person", "look_up"] as const) {
    expect(await ask(method, nobody)).toBe("No account found with that name or ID, or this person accepts messages only from contacts. Check the spelling.");
    expect(await ask(method, { code: "BUSY", retry: "later" })).toBe("Could not look that up. Check your connection and try again.");
  }
  // Everything that may have changed something stays uncertain.
  expect(await ask("open_chat", nobody)).toBe("No confirmation. Check the conversation before trying again.");
  const last = session.call("find_person", {}).catch((e: Error) => e.message);
  p.child.emit("exit");
  expect(await last).toBe("Could not look that up. Check your connection and try again.");
});

it("reports helper exit only when the child has ended", async () => {
  const p = await helper();
  const session = await p.ready();
  const exited = vi.fn();
  void session.exited!.then(exited);
  p.abort.abort();
  await Promise.resolve();
  expect(exited).not.toHaveBeenCalled();
  p.child.emit("close", 0);
  await Promise.resolve();
  expect(exited).toHaveBeenCalledOnce();
});

it.each(["connect","create_account","recover_with_password","delete_account"] as const)(
  "gives the private %s connection time, then ends the session once", async method => {
    const p = await helper(false, "onion:127.0.0.1:4141");
    const s = await p.ready();
    vi.useFakeTimers();
    const pending = s.call(method).catch((e: Error) => e.message);
    vi.advanceTimersByTime(91_000);
    expect(p.child.kill).not.toHaveBeenCalled();
    vi.advanceTimersByTime(29_000);
    expect(await pending).toContain("No confirmation");
    expect(p.child.kill).toHaveBeenCalledOnce();
    expect(p.writes).toHaveLength(2);
  },
);
it.each([["direct","connect"],["onion:127.0.0.1:4141","send"],["onion:127.0.0.1:4141","stay_connected"]] as const)(
  "keeps the ordinary deadline for %s %s", async (route, method) => {
    const p = await helper(false, route);
    const s = await p.ready();
    vi.useFakeTimers();
    const pending = s.call(method).catch((e: Error) => e.message);
    vi.advanceTimersByTime(30_000);
    expect(await pending).toContain("No confirmation");
    expect(p.child.kill).toHaveBeenCalledOnce();
  },
);
it.each([
  ["onion:127.0.0.1:4141","change_account_setting",false,1],
  ["onion:127.0.0.1:4141","change_account_setting",true,0],
  // A line that is only queued still waits for its receipt.
  ["onion:127.0.0.1:4141","send",true,1],
  ["onion:127.0.0.1:4141","connect",false,0],
  ["direct","change_account_setting",false,0],
] as const)("asks after twelve seconds whether the line is still alive (%s, %s, answered: %s)", async (route, method, answered, asked) => {
  const unanswered = setup.unanswered = vi.fn();
  const p = await helper(false, route);
  const s = await p.ready();
  vi.useFakeTimers();
  const pending = s.call(method).catch(() => {});
  if (answered) {
    p.reply({ id: 1, result: null });
    await pending;
  }
  vi.advanceTimersByTime(11_999);
  expect(unanswered).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(unanswered).toHaveBeenCalledTimes(asked);
  expect(p.child.kill).not.toHaveBeenCalled();
  p.abort.abort();
  await pending;
});
it.each([
  ["LIMIT","never"],
  ["BUSY","later"],
  ["INVALID","never"],
])("leaves the line alone after ARC refused to queue a message (%s)", async (code, retry) => {
  const unanswered = setup.unanswered = vi.fn();
  const p = await helper(false, "onion:127.0.0.1:4141");
  const s = await p.ready();
  vi.useFakeTimers();
  const refused = s.call("send").catch(() => {});
  p.reply({ id: 1, error: { code, retry } });
  await refused;
  vi.advanceTimersByTime(29_999);
  expect(unanswered).not.toHaveBeenCalled();
  p.abort.abort();
});
it("asks again for a call that still waits after something else came in, and only once for a queued line", async () => {
  // Something came in two seconds after the start, and nothing since.
  const unanswered = setup.unanswered = vi.fn<() => number | undefined>().mockReturnValueOnce(2_000);
  const p = await helper(false, "onion:127.0.0.1:4141");
  const s = await p.ready();
  vi.useFakeTimers();
  const waiting = s.call("change_account_setting").catch(() => {});
  vi.advanceTimersByTime(12_000);
  expect(unanswered).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1_999);
  expect(unanswered).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(unanswered).toHaveBeenCalledTimes(2);
  p.reply({ id: 1, result: null });
  await waiting;
  // The second message has no answer of its own to wait for. What came in can be its receipt.
  unanswered.mockReset().mockReturnValue(2_000);
  const queued = s.call("send");
  p.reply({ id: 2, result: { message: 1 } });
  await queued;
  vi.advanceTimersByTime(29_000);
  expect(unanswered).toHaveBeenCalledTimes(1);
  // An answer ends the asking.
  unanswered.mockClear();
  const answered = s.call("chats");
  vi.advanceTimersByTime(13_000);
  expect(unanswered).toHaveBeenCalledTimes(1);
  p.reply({ id: 3, result: [] });
  await answered;
  vi.advanceTimersByTime(29_000);
  expect(unanswered).toHaveBeenCalledTimes(1);
  expect(p.child.kill).not.toHaveBeenCalled();
  p.abort.abort();
});
it("has the server answer one small question at a time, and never ends over it", async () => {
  const p = await helper(false, "onion:127.0.0.1:4141");
  const s = await p.ready();
  // The first line is the passphrase.
  const asked = () => p.writes.join("").split("\n").slice(1, -1).map(row => JSON.parse(row))
    .filter(row => row.method === "plain_watched").map(row => row.id);
  vi.useFakeTimers();
  s.ask!();
  s.ask!();
  expect(asked()).toEqual([1]);
  // Every other call without an answer ends the session after half a minute.
  vi.advanceTimersByTime(600_000);
  expect(p.child.kill).not.toHaveBeenCalled();
  s.ask!();
  expect(asked()).toEqual([1]);
  p.reply({ id: 1, error: { code: "CONNECTION_LOST", retry: "later" } });
  await vi.waitFor(() => { s.ask!(); expect(asked()).toEqual([1, 2]); });
  p.reply({ id: 2, result: [] });
  const chats = s.call("chats");
  p.reply({ id: 3, result: [] });
  expect(await chats).toEqual([]);
  expect(p.child.kill).not.toHaveBeenCalled();
  p.abort.abort();
  s.ask!();
  expect(asked()).toEqual([1, 2]);
});
it("asks nothing after the session has ended", async () => {
  const unanswered = setup.unanswered = vi.fn();
  const p = await helper(false, "onion:127.0.0.1:4141");
  const s = await p.ready();
  vi.useFakeTimers();
  const pending = s.call("send").catch(() => {});
  p.abort.abort();
  await pending;
  vi.advanceTimersByTime(60_000);
  expect(unanswered).not.toHaveBeenCalled();
});
it("creates the profile on the chosen private route", async () => {
  const p = await helper(true, "onion:127.0.0.1:4141");
  p.abort.abort();
  await expect(p.session).rejects.toThrow("Could not create");
  expect(spawn.mock.calls[0][1].slice(-2)).toEqual(["--route", "onion:127.0.0.1:4141"]);
});

it.each(["expect_identity", "look_up", "open_chat", "accept_identity", "send"] as const)(
  "preserves a definite identity refusal from %s without passing through diagnostics", async method => {
    const p = await helper();
    const session = await p.ready();
    const result = session.call(method);
    p.reply({ id: 1, error: { code: "IDENTITY_DIFFERS", retry: "never", detail: "private diagnostic" } });
    await expect(result).rejects.toMatchObject({ code: "IDENTITY_DIFFERS", message: expect.stringMatching(/does not match/i) });
    await expect(result).rejects.not.toThrow("private");
    p.abort.abort();
  });

it("clears a private connection warning from the authenticated status even without an event", async () => {
  const report = setup.report = vi.fn();
  const p = await helper(false,"onion:127.0.0.1:4141");
  const session = await p.ready();
  const status = session.call("status");
  p.reply({id:1,result:{status:"online",has_chats:true}});
  await status;
  p.abort.abort();
  expect(report).toHaveBeenCalledWith("online");
});

it.each(["profile","session","send","stay_connected","delete_account","change_settings"] as const)(
  "never dispatches direct after losing consent before %s", async stage=>{
    let allowed = !["profile","session"].includes(stage);
    Object.assign(setup,{ directAllowed:()=>allowed });
    if (stage === "profile" || stage === "session") {
      spawn.mockClear();
      spawn.mockImplementationOnce(()=>{throw Error("unexpected direct launch");});
      await expect(start(setup,"test input",stage==="profile",new AbortController().signal,()=>{},"direct")).rejects.toThrow();
      expect(spawn).not.toHaveBeenCalled();
      spawn.mockReset();
      return;
    }
    const p = await helper();
    const s = await p.ready();
    allowed = false;
    const pending = s.call(stage).catch(()=>{});
    const attempted = p.writes.slice(1);
    p.abort.abort();
    await pending;
    expect(attempted).toHaveLength(0);
    expect(p.child.kill).toHaveBeenCalledOnce();
  });

it.each([undefined,"","onion:127.0.0.1:0","onion:127.0.0.1:65536","onion:localhost:443"])(
  "never defaults a missing or invalid route (%s) to direct",async route=>{
    spawn.mockReset().mockImplementationOnce(()=>{throw Error("unexpected launch");});
    await expect(start(setup,"test input",true,new AbortController().signal,()=>{},route as "direct")).rejects.toThrow();
    expect(spawn).not.toHaveBeenCalled();
  });

it.each(["direct","onion:127.0.0.1:4141"] as const)("a late status read cannot overrule a newer disconnect on %s", async route=>{
  const report = setup.report = vi.fn();
  const p = await helper(false,route);
  const s = await p.ready();
  const pending = s.call("status");
  p.reply({event:"status",status:"waiting"});
  p.reply({id:1,result:{status:"online",has_chats:true}});
  await pending;
  expect(report.mock.calls).toEqual([["waiting"]]);
  p.reply({event:"status",status:"online",has_chats:true});
  expect(report).toHaveBeenLastCalledWith("online");
  p.reply({event:"status",status:"online",has_chats:false});
  expect(report).toHaveBeenLastCalledWith("waiting");
  p.abort.abort();
});

it.each(["restart","newer read"])("discards a delayed online status after a %s",async cause=>{
  const report = vi.fn();
  let transport = 1;
  Object.assign(setup,{report,transport:()=>transport});
  const p = await helper(false,"onion:127.0.0.1:4040");
  const session = await p.ready();
  const pending = session.call("status");
  if (cause === "restart") transport++;
  else {
    const current = session.call("status");
    p.reply({id:2,result:{status:"off"}});
    await current;
  }
  p.reply({id:1,result:{status:"online",has_chats:true}});
  await pending;
  expect(report).not.toHaveBeenCalledWith("online");
  p.abort.abort();
});

it("does not start a direct session without a decision from the route owner",async()=>{
  delete setup.directAllowed;
  spawn.mockImplementationOnce(()=>{throw Error("unexpected direct launch");});
  await expect(start(setup,"test input",false,new AbortController().signal,()=>{},"direct")).rejects.toThrow();
  expect(spawn).toHaveBeenCalledTimes(0);
});

it("stops a direct session on an unreadable decision before a waiting send",async()=>{
  const p = await helper();
  const session = await p.ready();
  Object.assign(setup,{directAllowed(){throw Error("unreadable");}});
  const pending = Promise.resolve().then(()=>session.call("send")).catch(()=>{});
  await Promise.resolve();
  const attempts = p.writes.slice(1);
  const stopped = p.child.kill.mock.calls.length;
  p.abort.abort();
  await pending;
  expect(attempts).toHaveLength(0);
  expect(stopped).toBe(1);
});

it.each(["full pipe", "LIMIT", "BUSY"])("keeps a definitively refused send editable on %s and never retries it", async when => {
  const { InboxHost } = await import("./inbox.js");
  const p = await helper();
  const session = await p.ready();
  const owner = "a_" + "A".repeat(22), peer = "a_" + "B".repeat(22);
  const chat = { id: 2, with: { person: peer }, state: "active", hold: null, unread: 0, waiting: 0 };
  const replies: Record<string, unknown> = {
    settings: { route: "direct", relay: "test" }, account: { id: owner, is_removed: false },
    status: { status: "online", has_chats: true }, retention: { retention: "forever" },
    chats: [chat], chat, messages: [], nicknames: {},
    person: { account: peer, is_verified: true, has_new_identity: false, safety_number: "12345 67890 12345" },
  };
  const host = new InboxHost({ ...setup, route: () => "direct" }, vi.fn(), () => true, async () => ({
    stop() {}, async call(m, args) {
      if (m !== "send") return replies[m] ?? null;
      const result = session.call("send", args);
      if (when !== "full pipe") p.reply({ id: 1, error: { code: when, retry: when === "LIMIT" ? "never" : "later" } });
      return result;
    },
  }));
  expect((await host.backgroundUnlock("temporary test phrase")).ok).toBe(true);
  expect((await host.handle({ action: "show", chat: 2 })).ok).toBe(true);
  const pending = when === "full pipe" ? Array.from({ length: 8 }, () => session.call("status").catch(() => null)) : [];
  const result = await host.handle({ action: "send", chat: 2, account: peer, text: "only once" });
  p.abort.abort();
  await Promise.all(pending);
  expect(p.writes.filter(data => data.includes("only once"))).toHaveLength(when === "full pipe" ? 0 : 1);
  expect(result).toMatchObject({ ok: false, unsent: true });
});

it.each(["late refusal", "unknown retry"])("distinguishes a stopped direct write from an earlier uncertain send on %s", async when => {
  const p = await helper();
  const session = await p.ready();
  const first = session.call("send", { chat: 2, text: "in flight" });
  if (when === "unknown retry") p.reply({ id: 1, error: { code: "BUSY", retry: "unknown" } });
  setup.directAllowed = () => false;
  const second = session.call("send", { chat: 2, text: "still here" });
  p.reply({ id: 1, error: { code: "LIMIT", retry: "never" } });
  await expect(first).rejects.toThrow("No confirmation");
  await expect(second).rejects.toBeInstanceOf(SendRefused);
  setup.directAllowed = () => true;
  await expect(session.call("send")).rejects.toBeInstanceOf(SendRefused);
  expect(p.writes.slice(1).map(s => JSON.parse(s).params.text)).toEqual(["in flight"]);
  expect(p.child.kill).toHaveBeenCalledOnce();
});

it.each([true, false])("rechecks direct permission before the first pipe write (create %s)", async create => {
  setup.directAllowed = () => spawn.mock.calls.length === 0;
  const p = await helper(create);
  p.abort.abort();
  await expect(p.session).rejects.toThrow();
  expect(p.writes).toEqual([]);
  expect(p.child.kill).toHaveBeenCalledOnce();
});

it("allows a quiet change only with no call or receipt outstanding, even after a late chat list",async()=>{
  const now = vi.spyOn(performance,"now").mockReturnValue(1_000_000);
  const p = await helper(false,"onion:127.0.0.1:4141");
  const s = await p.ready();
  try {
    expect(s.idle).toBe(false);
    const list = s.call("chats");
    p.reply({id:1,result:[{waiting:0}]});
    await list;
    expect(s.idle).toBe(true);
    const call = s.call("change_account_setting");
    expect(s.idle).toBe(false);
    p.reply({id:2,result:null});
    await call;
    expect(s.idle).toBe(true);
    const stale = s.call("chats"), send = s.call("send");
    p.reply({id:4,result:{message:1}});
    p.reply({id:3,result:[{waiting:0}]});
    await Promise.all([send,stale]);
    expect(s.idle).toBe(false);
    now.mockReturnValue(1_020_000);
    for (const [id,waiting] of [[5,1],[6,0]]) {
      const current = s.call("chats");
      p.reply({id,result:[{waiting:0},{waiting}]});
      await current;
      expect(s.idle).toBe(!waiting);
    }
    s.ask!();
    expect(s.idle).toBe(false);
    p.reply({id:7,result:[]});
    expect(s.idle).toBe(true);
    expect(p.writes).toHaveLength(8);
  } finally { p.abort.abort(); now.mockRestore(); }
  expect(s.idle).toBe(false);
});

it("waits for a pause of twenty seconds in the conversation before a quiet change, whoever wrote last",async()=>{
  let at = 1_000_000;
  const now = vi.spyOn(performance,"now").mockImplementation(()=>at);
  const p = await helper(false,"onion:127.0.0.1:4141");
  const s = await p.ready();
  let id = 0;
  const list = async () => {
    const call = s.call("chats");
    p.reply({id:++id,result:[{waiting:0}]});
    await call;
  };
  try {
    await list();
    expect(s.idle).toBe(true);
    p.reply({event:"message",chat:1});
    expect(s.idle).toBe(false);
    at += 19_999;
    expect(s.idle).toBe(false);
    at++;
    expect(s.idle).toBe(true);
    // Its receipt is there at once, and the conversation still goes on.
    const send = s.call("send");
    p.reply({id:++id,result:{message:1}});
    await send;
    await list();
    expect(s.idle).toBe(false);
    at += 19_999;
    expect(s.idle).toBe(false);
    at++;
    expect(s.idle).toBe(true);
    // Other news of the server is no line.
    p.reply({event:"person"});
    expect(s.idle).toBe(true);
  } finally { p.abort.abort(); now.mockRestore(); }
});

it("reports a permanent login refusal from events and answers, ignoring stale status reads", async () => {
  const report = setup.report = vi.fn();
  const p = await helper(), s = await p.ready();
  const error = { code:"LOGIN_REFUSED", retry:"never", detail:"this device was removed from the account, or the account is suspended", text:"The relay refused the login." };
  const off = { status:"off", error };
  const old = s.call("status");
  p.reply({event:"status", ...off});
  p.reply({id:1, result:{status:"online",has_chats:true}});
  await old;
  expect(s.authenticated).toBe(false);
  const read = s.call("status");
  p.reply({id:2, result:off});
  await read;
  for (const row of [{status:"connecting",error}, {status:"off"}, {status:"off",error:{...error,retry:"later"}}])
    p.reply({event:"status", ...row});
  const late = s.call("status");
  p.reply({event:"status",status:"online",has_chats:true});
  p.reply({id:3,result:off});
  await late;
  expect(s.authenticated).toBe(true);
  p.abort.abort();
  expect(report.mock.calls.flat()).toEqual(["signedOut","signedOut","waiting","waiting","waiting","online"]);
});

it("drops every queued receipt check on Lock, including a rescheduled check", async () => {
  vi.useFakeTimers();
  setup.unanswered = vi.fn(() => 3000);
  const p = await helper(false, "onion:127.0.0.1:4141");
  const session = await p.ready();
  for (let id = 1; id <= 3; id++) {
    const queued = session.call("send");
    if (id === 1) await vi.advanceTimersByTimeAsync(12_000);
    p.reply({ id, result: {} });
    await queued;
  }
  expect(vi.getTimerCount()).toBe(3);
  p.abort.abort();
  expect(vi.getTimerCount()).toBe(0);
});
