import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MessageConnection } from "./connection.js";
import type { launchTor } from "./tor.js";

const storage = vi.hoisted(()=>({
  isEncryptionAvailable:vi.fn(()=>true),
  encryptString:vi.fn((text:string)=>Buffer.from(text).reverse()),
  decryptString:vi.fn((data:Buffer)=>Buffer.from(data).reverse().toString()),
}));
vi.mock("../secureStorage.js",()=>({secureStorage:storage}));
const failure = vi.hoisted(()=>({at:""}));
vi.mock("node:fs",async original=>{
  const fs = await original<typeof import("node:fs")>();
  return {...fs,
    unlinkSync(path:string) {
      if (path.endsWith("messages-address") && ["unlink","replace","empty"].includes(failure.at)) throw Error("unlink");
      fs.unlinkSync(path);
    },
    renameSync(from:string,to:string) {
      if (to.endsWith("messages-address") && ["replace","empty"].includes(failure.at)) throw Error("replace");
      fs.renameSync(from,to);
    },
    ftruncateSync(fd:number,size:number) {
      if (failure.at === "empty") throw Error("empty");
      fs.ftruncateSync(fd,size);
    },
    openSync(path:string,flags:string|number,mode?:number){
      if (failure.at === "open" && flags === "r" && fs.statSync(path).isDirectory()) throw Error("open");
      return fs.openSync(path,flags,mode);
    },
    fsyncSync(fd:number) {
      if (failure.at === "fsync" && fs.fstatSync(fd).isDirectory()) throw Error("fsync");
      fs.fsyncSync(fd);
    },
  };
});
afterEach(()=>{failure.at = ""; vi.clearAllMocks();});

const target = {name:"a".repeat(56)+".onion",port:443};
const cleanup: Array<()=>void> = [];
afterEach(()=>{ for (const fn of cleanup.splice(0).reverse()) fn(); vi.useRealTimers(); });

function fixture(missing = false) {
  vi.useFakeTimers();
  const home = mkdtempSync(join(tmpdir(),"conn-"));
  cleanup.push(()=>rmSync(home,{recursive:true,force:true}));
  const gate = {port:9999,improve:vi.fn(()=>false),cancel:vi.fn(),close:vi.fn(),disconnect:vi.fn(),heard:vi.fn(()=>performance.now()),asked:vi.fn(():number|undefined=>undefined)};
  const listen = vi.fn(async()=>gate);
  const torCommand = vi.fn(async()=>({file:"tor",args:[],env:{}}));
  const launch = vi.fn(()=>{
    const events = new EventEmitter();
    const child = Object.assign(events,{stdout:new PassThrough(),kill:vi.fn(()=>events.emit("close"))});
    return child as unknown as ReturnType<typeof launchTor>;
  });
  const changed = vi.fn();
  const way = vi.fn(async()=>"192.168.1.20");
  const session = {idle:vi.fn(()=>true),waits:vi.fn(()=>false),dial:vi.fn(),ask:vi.fn()};
  const make = () => {
    const c = new MessageConnection(home,"bundle",undefined,missing ? undefined : target,changed,{listen,torCommand,launchTor:launch},undefined,session,way);
    cleanup.push(()=>c.stop());
    return c;
  };
  return {home,c:make(),make,listen,gate,torCommand,launch,changed,way,session,child:()=>launch.mock.results.at(-1)!.value};
}
it.each([
  ["another network",["192.168.1.20","10.0.0.7"]],
  ["the same network after a gap",["192.168.1.20","","","192.168.1.20"]],
  ["a network after a start without one",["","192.168.1.20"]],
])("connects again at once on %s",async(_,places)=>{
  const f = fixture();
  f.way.mockImplementation(async()=>places.length > 1 ? places.shift()! : places[0]);
  await f.c.route();
  f.c.report("online");
  expect(f.c.state).toBe("ready");
  const first = f.child();
  await vi.advanceTimersByTimeAsync((places.length-1)*5000);
  expect(first.kill).not.toHaveBeenCalled();
  expect(f.gate.disconnect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(first.kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  expect(f.gate.disconnect).toHaveBeenCalledOnce();
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.listen).toHaveBeenCalledOnce();
  f.c.report("online");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.child().kill).not.toHaveBeenCalled();
  expect(f.c.state).toBe("ready");
});
it("closes a silent line at once when something waits on it, and leaves every other one alone",async()=>{
  const f = fixture();
  await f.c.route();
  const heard = performance.now();
  f.gate.heard.mockReturnValue(heard);
  await vi.advanceTimersByTimeAsync(60_000);
  // Still connecting. Tor has its own rules there.
  expect(f.c.unanswered()).toBeUndefined();
  expect(f.gate.disconnect).not.toHaveBeenCalled();
  f.c.report("online");
  f.gate.heard.mockReturnValue(performance.now()-10_000);
  expect(f.c.unanswered()).toBe(2_000);
  f.gate.heard.mockReturnValue(performance.now()-11_999);
  expect(f.c.unanswered()).toBe(1);
  expect(f.gate.disconnect).not.toHaveBeenCalled();
  f.gate.heard.mockReturnValue(performance.now()-12_000);
  expect(f.c.unanswered()).toBeUndefined();
  expect(f.gate.disconnect).toHaveBeenCalledOnce();
  // The same Tor goes on. Only the line is new.
  expect(f.child().kill).not.toHaveBeenCalled();
  expect(f.launch).toHaveBeenCalledOnce();
  f.c.stop();
  f.gate.disconnect.mockClear();
  expect(f.c.unanswered()).toBeUndefined();
  expect(f.gate.disconnect).not.toHaveBeenCalled();
});
it("asks the server something small on a quiet line, and closes one that does not answer, so that a reader does not miss new lines",async()=>{
  const f = fixture();
  await f.c.route();
  f.gate.heard.mockReturnValue(performance.now());
  // Still connecting. Tor has its own rules there.
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.session.ask).not.toHaveBeenCalled();
  f.c.report("online");
  f.gate.heard.mockReturnValue(performance.now());
  await vi.advanceTimersByTimeAsync(20_000);
  expect(f.session.ask).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.session.ask).toHaveBeenCalledOnce();
  // Whoever got an answer is left alone, however quiet the chat is.
  f.gate.heard.mockImplementation(()=>performance.now());
  await vi.advanceTimersByTimeAsync(300_000);
  expect(f.session.ask).toHaveBeenCalledOnce();
  expect(f.gate.disconnect).not.toHaveBeenCalled();
  const asked = performance.now();
  f.gate.heard.mockReturnValue(asked-25_000);
  f.gate.asked.mockReturnValue(asked);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.gate.disconnect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.gate.disconnect).toHaveBeenCalledOnce();
  // The same Tor goes on. Only the line is new, and after an answer it stays.
  f.gate.asked.mockReturnValue(undefined);
  f.gate.heard.mockImplementation(()=>performance.now());
  await vi.advanceTimersByTimeAsync(300_000);
  expect(f.gate.disconnect).toHaveBeenCalledOnce();
  expect(f.child().kill).not.toHaveBeenCalled();
  expect(f.launch).toHaveBeenCalledOnce();
});
it("keeps its connection without a network, and stops looking when it ends",async()=>{
  const f = fixture();
  await f.c.route();
  expect(f.way).toHaveBeenCalledOnce();
  f.way.mockResolvedValue("");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.child().kill).not.toHaveBeenCalled();
  f.c.stop();
  f.way.mockClear();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.way).not.toHaveBeenCalled();
});
it("waits longer each time while the network keeps changing",async()=>{
  const f = fixture();
  let place = 0;
  f.way.mockImplementation(async()=>`10.0.0.${++place}`);
  await f.c.route();
  const starts: number[] = [];
  for (let second = 1; second <= 100; second++) {
    const before = f.launch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    if (f.launch.mock.calls.length > before) starts.push(second);
  }
  expect(starts).toEqual([6,13,22,35,56,91]);
});
it("never lets a late look end a newer Tor, and survives one that fails",async()=>{
  const f = fixture();
  await f.c.route();
  await vi.advanceTimersByTimeAsync(0);
  let late!: (place: string) => void;
  f.way.mockReturnValueOnce(new Promise(resolve=>{ late = resolve; }));
  await vi.advanceTimersByTimeAsync(5000);
  await f.c.retry();
  const next = f.child();
  expect(f.launch).toHaveBeenCalledTimes(2);
  late("10.0.0.7");
  await vi.advanceTimersByTimeAsync(20_000);
  f.way.mockRejectedValueOnce(Error("test"));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(next.kill).not.toHaveBeenCalled();
});
const up = (f: ReturnType<typeof fixture>) => {
  f.child().stdout.write("Bootstrapped 100% (done): Done\n");
  return vi.advanceTimersByTimeAsync(0);
};
it("starts Tor anew every minute while the chat server is away, connects at once each time and stops when it answers",async()=>{
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(f.launch).toHaveBeenCalledOnce();
  expect(f.session.dial).not.toHaveBeenCalled();
  await up(f);
  expect(f.session.dial).toHaveBeenCalledOnce();
  f.c.report("online");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.launch).toHaveBeenCalledOnce();
  f.c.report("waiting");
  // Each failed attempt reports again. None of them puts the new start off.
  for (let i = 0; i < 5; i++) { await vi.advanceTimersByTimeAsync(11_000); f.c.report("waiting"); }
  await vi.advanceTimersByTimeAsync(4999);
  expect(f.child().kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(f.child().kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.session.dial).toHaveBeenCalledOnce();
  await up(f);
  expect(f.session.dial).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(58_999);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.c.state).toBe("away");
  await vi.advanceTimersByTimeAsync(3001);
  expect(f.launch).toHaveBeenCalledTimes(3);
  expect(f.c.state).toBe("away");
  await up(f);
  f.c.report("online");
  expect(f.c.state).toBe("ready");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.launch).toHaveBeenCalledTimes(3);
  expect(f.listen).toHaveBeenCalledOnce();
});
// What Tor prints when it reaches its first relay, and when that relay has answered.
const greeting = async(f: ReturnType<typeof fixture>, ms: number) => {
  f.child().stdout.write("Bootstrapped 10% (conn_done): Connected to a relay\n");
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(ms);
  f.child().stdout.write("Bootstrapped 15% (handshake_done): Handshake with a relay done\n");
  await vi.advanceTimersByTimeAsync(0);
};
const patience = (f: ReturnType<typeof fixture>) => f.torCommand.mock.calls.map(call=>(call as unknown[])[4]);
it("gives Tor its own time for a way through the relays on a slow network, until the network changes",async()=>{
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  await greeting(f,2500);
  expect(f.child().kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
  await vi.advanceTimersByTimeAsync(1000);
  expect(patience(f)).toEqual([false,true]);
  // This Tor is left alone, and without the chat server it gets twice the time.
  await greeting(f,6000);
  await up(f);
  await vi.advanceTimersByTimeAsync(119_000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(3000);
  expect(patience(f)).toEqual([false,true,true]);
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(12_000);
  expect(patience(f)).toEqual([false,true,true,false]);
  expect(f.listen).toHaveBeenCalledOnce();
});
it("leaves Tor alone when the first relay answers in time, and measures with every start",async()=>{
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  await greeting(f,2400);
  await up(f);
  f.c.report("online");
  await vi.advanceTimersByTimeAsync(600_000);
  expect(f.child().kill).not.toHaveBeenCalled();
  f.child().emit("close");
  await vi.advanceTimersByTimeAsync(1000);
  // Only a busy relay. The next one answers at once, so the start after that is a normal one.
  await greeting(f,3000);
  await vi.advanceTimersByTimeAsync(2000);
  await greeting(f,100);
  expect(f.child().kill).not.toHaveBeenCalled();
  f.child().emit("close");
  await vi.advanceTimersByTimeAsync(4000);
  expect(patience(f)).toEqual([false,false,true,false]);
});
it("does not end Tor under a sign-up, and gives the next try more time",async()=>{
  const f = fixture();
  await f.c.route();
  await greeting(f,3000);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.child().kill).not.toHaveBeenCalled();
  f.c.stop(true);
  await vi.advanceTimersByTimeAsync(0);
  await f.c.route();
  expect(patience(f)).toEqual([false,true]);
});
it("starts Tor anew for a form that nobody has sent yet",async()=>{
  const f = fixture();
  await f.c.route(true);
  await greeting(f,3000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(patience(f)).toEqual([false,true]);
});
it("does not start Tor anew without a network or while an account is being made",async()=>{
  const f = fixture();
  await f.c.route();
  await up(f);
  await vi.advanceTimersByTimeAsync(130_000);
  expect(f.session.waits).toHaveBeenCalledTimes(2);
  f.session.waits.mockReturnValue(true);
  f.way.mockResolvedValue("");
  await vi.advanceTimersByTimeAsync(300_000);
  expect(f.launch).toHaveBeenCalledOnce();
  f.way.mockResolvedValue("192.168.1.20");
  await vi.advanceTimersByTimeAsync(6000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  f.c.stop();
  await vi.advanceTimersByTimeAsync(300_000);
  expect(f.launch).toHaveBeenCalledTimes(2);
});
it.each(["online","away"])("judges a new network by itself after the old one was %s",async before=>{
  const f = fixture();
  await f.c.route();
  await up(f);
  if (before === "online") f.c.report("online");
  else await vi.advanceTimersByTimeAsync(120_000);
  expect(f.c.state).toBe(before === "online" ? "ready" : "away");
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.c.state).toBe("blocked");
});
it("is back within two minutes after the chat server was away for long, and at once on another network",async()=>{
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  const starts = [0];
  for (let second = 1; second <= 900; second++) {
    const before = f.launch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    if (f.launch.mock.calls.length > before || second === 1) await up(f);
    if (f.launch.mock.calls.length > before) starts.push(second);
  }
  const gaps = starts.slice(1).map((at,i)=>at-starts[i]);
  expect(gaps.length).toBeGreaterThan(8);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(91);
  const before = f.launch.mock.calls.length;
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(37_000);
  expect(f.launch.mock.calls.length).toBeGreaterThan(before);
  await up(f);
  const again = f.launch.mock.calls.length;
  await vi.advanceTimersByTimeAsync(5000);
  f.way.mockResolvedValue("10.0.0.8");
  await vi.advanceTimersByTimeAsync(6000);
  expect(f.launch).toHaveBeenCalledTimes(again+1);
});
it("takes back that the network may block the connection once Tor gets through",async()=>{
  const f = fixture();
  await f.c.route();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.c.state).toBe("blocked");
  await up(f);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.c.state).toBe("away");
  await f.c.retry();
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.c.state).toBe("blocked");
});
it.each(["192.168.1.20","10.0.0.7"])("says within seconds that the computer is offline, and connects again over %s",async back=>{
  const f = fixture();
  await f.c.route();
  await up(f);
  f.c.report("online");
  f.way.mockResolvedValue("");
  const heard = performance.now();
  f.gate.heard.mockReturnValue(heard);
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.c.state).toBe("offline");
  f.c.report("waiting");
  // A message queued now makes ARC report its old line, which still looks open. Nothing has come in since.
  f.c.report("online");
  expect(f.c.state).toBe("offline");
  await vi.advanceTimersByTimeAsync(300_000);
  expect(f.c.state).toBe("offline");
  expect(f.launch).toHaveBeenCalledTimes(1);
  f.way.mockResolvedValue(back);
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  await up(f);
  f.c.report("online");
  expect(f.c.state).toBe("ready");
});
it("takes the offline note back when Tor starts anew on a network",async()=>{
  const f = fixture();
  f.way.mockResolvedValue("");
  await f.c.route();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.c.state).toBe("offline");
  f.way.mockResolvedValue("10.0.0.7");
  f.child().emit("close");
  await vi.advanceTimersByTimeAsync(1000);
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(120_000);
  expect(f.c.state).toBe("blocked");
  f.way.mockResolvedValue("");
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.c.state).toBe("offline");
  f.c.stop(true);
  expect(f.c.state).toBe("hidden");
});
it("never looks while the address is shown",async()=>{
  const f = fixture();
  f.c.save(false);
  expect(await f.c.route()).toBe("direct");
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.way).not.toHaveBeenCalled();
});
it("does nothing before demand, shares one listener and restarts only after increasing waits and another check",async()=>{
  const f = fixture();
  expect(f.c.hidden).toBe(true);
  expect(f.listen).not.toHaveBeenCalled();
  expect(f.launch).not.toHaveBeenCalled();
  expect(await Promise.all([f.c.route(),f.c.route()])).toEqual(Array(2).fill("onion:127.0.0.1:9999"));
  expect(f.launch).toHaveBeenCalledOnce();
  for (const [i,ms] of [1000,2000,4000].entries()) {
    f.child().emit("close");
    await vi.advanceTimersByTimeAsync(ms-1);
    expect(f.launch).toHaveBeenCalledTimes(i+1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.launch).toHaveBeenCalledTimes(i+2);
    expect(f.torCommand).toHaveBeenCalledTimes(i+2);
    expect(f.listen).toHaveBeenCalledOnce();
  }
  f.c.stop();
  expect(f.child().kill).toHaveBeenCalledOnce();
  expect(f.gate.close).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(f.launch).toHaveBeenCalledTimes(4);
});

it("limits the whole connection to two minutes despite bootstrap progress and keeps a warning through repeated retries",async()=>{
  const f = fixture();
  await f.c.route();
  await vi.advanceTimersByTimeAsync(50_000);
  f.child().stdout.write("Bootstrapped 4");
  f.child().stdout.write("0% (loading_keys)\n");
  await vi.advanceTimersByTimeAsync(69_999);
  f.child().stdout.write("Bootstrapped 40% (loading_keys)\n");
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.c.state).toBe("blocked");
  f.c.report("waiting");
  expect(f.c.state).toBe("blocked");
  await f.c.retry();
  expect(f.c.state).toBe("connecting");
  expect(f.launch).toHaveBeenCalledTimes(2);
  expect(f.listen).toHaveBeenCalledOnce();
  f.child().stdout.write("Your system clock is wrong.\n");
  expect(f.c.state).toBe("clock");
  await vi.advanceTimersByTimeAsync(65_000);
  expect(f.c.state).toBe("clock");
  f.c.report("online");
  expect(f.c.state).toBe("ready");
  f.c.report("waiting");
  expect(f.c.state).toBe("connecting");
});

it("stays offline if the installed files change after a crash",async()=>{
  const f = fixture();
  await f.c.route();
  f.torCommand.mockRejectedValueOnce(Error("test"));
  f.child().emit("close");
  await vi.advanceTimersByTimeAsync(61_000);
  expect(f.launch).toHaveBeenCalledOnce();
  expect(f.c.state).toBe("damaged");
  expect(f.c.hidden).toBe(true);
});
it("never starts Tor or selects direct without onion lines and a private preference",async()=>{
  const f = fixture(true);
  await expect(f.c.route()).rejects.toThrow("cannot connect privately");
  expect(f.c.state).toBe("unavailable");
  expect(f.listen).not.toHaveBeenCalled();
  expect(f.launch).not.toHaveBeenCalled();
  f.c.save(false);
  expect(await f.make().route()).toBe("direct");
  f.c.save(true);
  await expect(f.make().route()).rejects.toThrow("cannot connect privately");
});
it("does not start a child after the app quit during verification",async()=>{
  const f = fixture();
  const pending = f.c.route();
  f.c.stop();
  await expect(pending).rejects.toThrow();
  expect(f.launch).not.toHaveBeenCalled();
});

it.each(["unlink","replace"])("keeps Hide across restart when direct consent resists %s",async at=>{
  const f = fixture();
  f.c.save(false);
  const path = join(f.home,"messages-address");
  const direct = readFileSync(path);
  failure.at = at;
  f.c.save(true);
  failure.at = "";
  expect(readFileSync(path)).not.toEqual(direct);
  expect(await f.make().route()).toBe("onion:127.0.0.1:9999");
});

it("requires fresh consent after Hide could neither remove, replace nor empty the direct choice",async()=>{
  const f = fixture();
  f.c.save(false);
  const path = join(f.home,"messages-address");
  const direct = readFileSync(path);
  failure.at = "empty";
  expect(()=>f.c.save(true)).toThrow();
  failure.at = "";
  expect(f.c.hidden).toBe(true);
  expect(readFileSync(path)).toEqual(direct);
  const next = f.make();
  expect(await next.route()).toBe("onion:127.0.0.1:9999");
  next.save(false);
  expect(await f.make().route()).toBe("direct");
});

it("stays private in memory if a disk error prevents saving the switch back on",async()=>{
  const f = fixture(true);
  f.c.save(false);
  expect(await f.c.route()).toBe("direct");
  const file = join(f.home,"messages-address");
  rmSync(file);
  mkdirSync(file);
  expect(()=>f.c.save(true)).toThrow();
  expect(f.c.hidden).toBe(true);
  await expect(f.c.route()).rejects.toThrow("cannot connect privately");
});
it("never resets the deadline on an unchanged ARC status or while Tor flaps",async()=>{
  const f = fixture();
  await f.c.route();
  f.child().stdout.write("Bootstrapped 20% (one)\n");
  await vi.advanceTimersByTimeAsync(35_000);
  f.c.report("waiting");
  f.child().emit("close");
  await vi.advanceTimersByTimeAsync(1001);
  f.child().stdout.write("Bootstrapped 20% (two)\n");
  await vi.advanceTimersByTimeAsync(84_000);
  expect(f.c.state).toBe("blocked");
});

it("gives signup its own two minutes even when the form warmed Tor earlier", async () => {
  const f = fixture();
  await f.c.route(true);
  await vi.advanceTimersByTimeAsync(80_000);
  await f.c.route();
  await vi.advanceTimersByTimeAsync(119_999);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.c.state).toBe("blocked");
  f.c.report("online");
  f.c.report("waiting");
  await vi.advanceTimersByTimeAsync(119_999);
  expect(f.c.state).toBe("connecting");
  await vi.advanceTimersByTimeAsync(1);
  expect(f.c.state).toBe("blocked");
});

it("ends a child that ignores shutdown even if its output pipe breaks", async () => {
  const f = fixture();
  await f.c.route();
  const child = f.child();
  child.kill.mockImplementation(()=>true);
  child.stdout.emit("error",Error("broken pipe"));
  f.c.stop();
  await vi.advanceTimersByTimeAsync(2500);
  expect(child.kill.mock.calls).toEqual([["SIGTERM"],["SIGKILL"]]);
  child.emit("close");
  expect(f.launch).toHaveBeenCalledOnce();
});

it("does not hang a retry or overlap children when a killed Tor never reports close",async()=>{
  const f = fixture();
  await f.c.route();
  const old = f.child();
  old.kill.mockImplementation(()=>true);
  const done = vi.fn();
  const retry = f.c.retry().then(done,done);
  await vi.advanceTimersByTimeAsync(120_001);
  const settled = done.mock.calls.length;
  const state = f.c.state;
  const launches = f.launch.mock.calls.length;
  old.emit("close");
  await retry;
  expect(settled).toBe(1);
  expect(state).toBe("blocked");
  expect(launches).toBe(1);
  expect(f.launch).toHaveBeenCalledOnce();
  await f.c.retry();
  expect(f.launch).toHaveBeenCalledTimes(2);
});

it("cleans up after repeated child and pipe errors, including errors raised while terminating",async()=>{
  const f = fixture();
  await f.c.route();
  const child = f.child();
  child.stdout.emit("error",Error("broken pipe"));
  expect(()=>child.stdout.emit("error",Error("late pipe error"))).not.toThrow();
  child.emit("error",Error("spawn"));
  expect(()=>child.emit("error",Error("late error"))).not.toThrow();
  child.kill.mockImplementation(()=>{ throw Error("already exiting"); });
  expect(()=>f.c.stop()).not.toThrow();
  await vi.advanceTimersByTimeAsync(3000);
  expect(f.gate.close).toHaveBeenCalledOnce();
  child.emit("close");
  expect(f.launch).toHaveBeenCalledOnce();
});

it("rejects a stalled listener after the deadline and closes a late arrival without launching Tor",async()=>{
  const f = fixture();
  let resolve!: (gate:typeof f.gate)=>void;
  f.listen.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  const result = vi.fn();
  const route = f.c.route().then(result,result);
  await vi.advanceTimersByTimeAsync(120_001);
  const count = result.mock.calls.length;
  resolve(f.gate);
  await route;
  await vi.advanceTimersByTimeAsync(0);
  expect(count).toBe(1);
  expect(f.gate.close).toHaveBeenCalledOnce();
  expect(f.launch).not.toHaveBeenCalled();
  expect(f.c.state).toBe("blocked");
});

it("disconnects as soon as Tor exits and backs off up to half a minute even if the pipe closes late",async()=>{
  const f = fixture();
  await f.c.route();
  f.c.report("online");
  for (const [i,ms] of [1,2,4,8,16,30,30,30].entries()) {
    const child = f.child();
    child.emit("exit",1);
    expect(f.gate.disconnect).toHaveBeenCalledTimes(i+1);
    expect(f.c.state).not.toBe("ready");
    await vi.advanceTimersByTimeAsync(ms*1000-1);
    expect(f.launch).toHaveBeenCalledTimes(i+1);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.launch).toHaveBeenCalledTimes(i+2);
    child.emit("close");
  }
  expect(f.c.state).toBe("blocked");
});

it("settles both waiters immediately if a lock interrupts verification",async()=>{
  const f = fixture();
  let resolve!: (command:{file:string,args:never[],env:{}})=>void;
  f.torCommand.mockImplementationOnce(()=>new Promise(done=>{resolve=done;}));
  const settled = vi.fn();
  const a = f.c.route().catch(settled), b = f.c.route().catch(settled);
  await vi.advanceTimersByTimeAsync(0);
  f.c.stop();
  await vi.advanceTimersByTimeAsync(0);
  const count = settled.mock.calls.length;
  resolve({file:"tor",args:[],env:{}});
  await Promise.all([a,b]);
  expect(count).toBe(2);
  expect(f.launch).not.toHaveBeenCalled();
});

it("checks direct consent again if the watcher missed a change while starting",()=>{
  const f = fixture();
  f.c.save(false);
  expect(f.c.directAllowed()).toBe(true);
  // Stay in the same event-loop turn, before any file event can run.
  f.make().save(true);
  vi.advanceTimersByTime(500);
  expect(f.c.hidden).toBe(true);
});

it("does not recheck an old direct session after Stop",()=>{
  const f = fixture();
  f.c.save(false);
  expect(f.c.directAllowed()).toBe(true);
  f.c.stop();
  storage.decryptString.mockClear();
  vi.advanceTimersByTime(500);
  expect(storage.decryptString).not.toHaveBeenCalled();
});

it("reports direct connection loss without ever calling it private",async()=>{
  const f = fixture();
  f.c.save(false);
  f.changed.mockClear();
  f.c.report("online");
  f.c.report("waiting");
  f.c.report("waiting");
  expect(f.changed.mock.calls).toEqual([["direct",true],["direct",false]]);
  expect(f.c.hidden).toBe(false);
  expect(f.launch).not.toHaveBeenCalled();
});

it.each(["open","fsync"])("keeps memory and the next start private after directory %s fails in either direction",async at=>{
  const f = fixture(true);
  for (const hidden of [false,true]) {
    if (hidden) f.c.save(false);
    failure.at = at;
    expect(()=>f.c.save(hidden)).toThrow();
    failure.at = "";
    const direct = [];
    for (const c of [f.c,f.make()]) {
      if (await c.route().catch(()=>null) === "direct") direct.push(c);
    }
    expect(direct).toHaveLength(0);
  }
});

it("only accepts sealed direct consent and does not ask the keychain about a missing file",async()=>{
  const f = fixture(true);
  const path = join(f.home,"messages-address");
  const sentence = "Show my internet address to the chat server.\n";
  expect(f.c.hidden).toBe(true);
  expect(storage.isEncryptionAvailable).not.toHaveBeenCalled();
  writeFileSync(path,sentence,{mode:0o600});
  const direct: string[] = [];
  const attempt = async()=>{
    const c = f.make();
    if (await c.route().catch(()=>null) === "direct") direct.push("direct");
    c.stop();
  };
  await attempt();
  f.c.save(false);
  const bytes = readFileSync(path);
  expect(bytes.includes(sentence)).toBe(false);
  expect(storage.decryptString(bytes)).toBe(sentence);
  expect(await f.make().route()).toBe("direct");
  storage.isEncryptionAvailable.mockReturnValueOnce(false);
  await attempt();
  storage.decryptString.mockImplementationOnce(()=>{throw Error("locked");});
  await attempt();
  for (const bad of [Buffer.alloc(0),bytes.subarray(1),Buffer.alloc(4097),Buffer.from("other")]) {
    writeFileSync(path,bad);
    await attempt();
  }
  expect(direct).toHaveLength(0);
});

it("refuses direct when the keyring is unavailable and can always turn Hide on",async()=>{
  const f = fixture(true);
  storage.isEncryptionAvailable.mockReturnValueOnce(false);
  expect(()=>f.c.save(false)).toThrow();
  expect(f.make().hidden).toBe(true);
  f.c.save(false);
  storage.isEncryptionAvailable.mockReturnValue(false);
  try {
    f.c.save(true);
    expect(f.make().hidden).toBe(true);
  } finally { storage.isEncryptionAvailable.mockReturnValue(true); }
  expect(f.make().hidden).toBe(true);
});

it("checks Tor after opening the listener, even if the files change while binding",async()=>{
  const f = fixture();
  f.listen.mockImplementationOnce(async()=>{
    f.torCommand.mockRejectedValueOnce(Error("changed while binding"));
    return f.gate;
  });
  const result = await f.c.route().catch(()=>null);
  expect(f.launch).not.toHaveBeenCalled();
  expect(result).toBeNull();
  expect(f.gate.close).toHaveBeenCalledOnce();
  expect(f.c.state).toBe("damaged");
});

it("staggers checks after a steady minute and marks only the planned reconnect for the page",async()=>{
  const f = fixture();
  vi.spyOn(Math,"random").mockReturnValue(0.5);
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  f.c.report("online");
  await vi.advanceTimersByTimeAsync(89_999);
  expect(f.gate.improve).not.toHaveBeenCalled();
  f.session.idle.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.gate.improve).toHaveBeenLastCalledWith(false);
  f.session.idle.mockReturnValue(true);
  f.gate.improve.mockReturnValueOnce(true);
  f.changed.mockClear();
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.gate.improve).toHaveBeenLastCalledWith(true);
  f.c.report("waiting");
  await vi.advanceTimersByTimeAsync(2000);
  f.c.report("waiting");
  expect(f.changed.mock.calls).toEqual([["connecting",true]]);
  f.c.report("online");
  f.gate.improve.mockClear();
  await vi.advanceTimersByTimeAsync(70_000);
  expect(f.gate.improve).not.toHaveBeenCalled();
  expect(f.launch).toHaveBeenCalledOnce();
  f.c.report("waiting");
  expect(f.changed.mock.calls.at(-1)).toEqual(["connecting"]);
});

it.each(["slow","offline","waiting","Tor exit","direct","lock","deletion"])("stops preparing a private stream on %s",async why=>{
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  f.c.report("online");
  await vi.advanceTimersByTimeAsync(125_000);
  expect(f.gate.improve).toHaveBeenCalled();
  f.gate.improve.mockClear();
  f.gate.cancel.mockClear();
  if (why === "slow") {
    f.session.waits.mockReturnValue(false);
    await greeting(f,3000);
    f.session.waits.mockReturnValue(true);
  }
  if (why === "offline") f.way.mockResolvedValue("");
  if (why === "waiting") f.c.report("waiting");
  if (why === "Tor exit") f.child().emit("exit");
  if (why === "direct") f.c.save(false);
  if (why === "lock") f.c.stop();
  if (why === "deletion") f.session.waits.mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(20_000);
  expect(f.gate.improve).not.toHaveBeenCalled();
  expect([f.gate.cancel,f.gate.disconnect,f.gate.close].some(fn=>fn.mock.calls.length)).toBe(true);
});

it("ends the notice of a planned exchange when the network changes meanwhile", async () => {
  const f = fixture();
  vi.spyOn(Math,"random").mockReturnValue(0);
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  f.c.report("online");
  f.gate.improve.mockReturnValueOnce(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.changed.mock.calls.at(-1)).toEqual(["connecting",true]);
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(f.gate.disconnect).toHaveBeenCalledOnce();
  expect(f.c.online).not.toBe(true);
  expect(f.changed.mock.calls.at(-1)).toEqual(["connecting"]);
});

it("leaves a signed out private connection alone across deadlines and network changes", async () => {
  const f = fixture();
  f.session.waits.mockReturnValue(true);
  await f.c.route();
  f.child().stdout.emit("data", Buffer.from("Bootstrapped 100%\n"));
  f.c.report("online");
  f.c.report("waiting");
  f.c.report("signedOut");
  f.c.report("waiting");
  await vi.advanceTimersByTimeAsync(180_000);
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(180_000);
  expect(f.changed.mock.calls.flat()).not.toContain("away");
  expect(f.launch).toHaveBeenCalledOnce();
  expect(f.child().kill).not.toHaveBeenCalled();
  expect(f.gate.improve).not.toHaveBeenCalled();
  expect(f.session.ask).not.toHaveBeenCalled();
  f.c.report("online");
  expect(f.c.state).toBe("ready");
});

it("nudges a waiting direct session once on route return, never after Hide or on every poll", async () => {
  const f = fixture();
  f.c.save(false);
  await f.c.route();
  f.way.mockResolvedValue("");
  f.c.report("waiting");
  await vi.advanceTimersByTimeAsync(5000);
  f.way.mockResolvedValue("10.0.0.7");
  await vi.advanceTimersByTimeAsync(5000);
  expect(f.session.dial).toHaveBeenCalledOnce();
  for (const place of ["", "10.0.0.8", "", "10.0.0.9"]) {
    f.way.mockResolvedValue(place);
    await vi.advanceTimersByTimeAsync(5000);
  }
  f.c.save(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.session.dial).toHaveBeenCalledOnce();
  expect(f.launch).not.toHaveBeenCalled();
});
