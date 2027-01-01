import { randomBytes } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { privateOffline, type ConnectionState } from "../../shared/messages.js";
import { listen, PRIVATE_CONNECT_MS } from "./forwarder.js";
import { SafeError, type ConnectionReport, type Route } from "./process.js";
import type { Onion } from "./route.js";
import { readHidden, saveHidden } from "./preferences.js";
import { launchTor, torCommand, type Manifest } from "./tor.js";
import { wayOut } from "./wayOut.js";

declare const __TOR_PIN__: Manifest | null;

const offline = () => new SafeError(privateOffline);
const services = { listen, launchTor, torCommand };
const LOOK_MS = 5000;
const RENEW_MS = 60_000;
const SLOW_MS = 2500;
export const SILENT_MS = 12_000;
const QUIET_MS = 25_000;
// What the connection has to know about the session it carries: whether it
// may start Tor anew under it, how to have it connect at once, and how to
// have it ask the server something small.
const nobody = { idle: () => false, waits: () => false, dial: () => {}, ask: () => {} };

// A single owner for the lifetime of the app, independent of the window.
// ARC keeps its port through a Tor restart. Only the private socket goes away.
export class MessageConnection {
  static bundled(userData: string, onion: Onion | undefined, changed: (state: ConnectionState, online?: boolean) => void, revoked: () => void,
      session = nobody) {
    const pin = typeof __TOR_PIN__ === "undefined" ? undefined : __TOR_PIN__ ?? undefined;
    const folder = process.resourcesPath ? join(process.resourcesPath,"agenc-tor") : "";
    return new MessageConnection(userData,folder,pin,onion,changed,services,revoked,session);
  }

  private readonly preference: string;
  private watcher?: FSWatcher;
  private directCheck?: NodeJS.Timeout;
  private lastNudge = -Infinity;
  private readonly data: string;
  private readonly socket: string;
  private gate?: Awaited<ReturnType<typeof listen>>;
  private child?: ReturnType<typeof launchTor>;
  private exited?: Promise<void>;
  private starting?: Promise<void>;
  private cancelStart?: () => void;
  private restart?: NodeJS.Timeout;
  private deadline?: NodeJS.Timeout;
  private epoch = 0;
  private launches = 0;
  private delay = 1000;
  private dialing = false;
  private signedOut = false;
  private current: ConnectionState;
  private shownOnline?: boolean;
  private place?: string;
  private lost = 0;
  private renewal?: NodeJS.Timeout;
  private reached = false;
  private slow = false;
  private greeting?: number;
  private checkAfter?: number;

  constructor(userData: string, private readonly folder: string, private readonly pin: Manifest | undefined,
      private readonly onion: Onion | undefined, private readonly changed: (state: ConnectionState, online?: boolean) => void,
      private readonly run = services, private readonly revoked = () => {}, private readonly session = nobody,
      private readonly way = wayOut) {
    this.preference = join(userData,"messages-address");
    this.data = join(userData,"messages-tor");
    this.socket = join(this.data,"s-"+randomBytes(6).toString("hex"));
    this.current = readHidden(this.preference) ? "hidden" : "direct";
  }
  get hidden() { return this.current !== "direct"; }
  get state() { return this.current; }
  get online() { return this.shownOnline; }
  get transport() { return this.launches; }

  // ARC reconnects by itself. End a running direct session if its consent
  // disappears, even when no new request is coming from the window.
  directAllowed() {
    if (this.hidden) return false;
    const revoke = () => {
      this.unwatch();
      this.revoked();
      this.show("hidden");
      return false;
    };
    try {
      if (!this.watcher) {
        const watcher = this.watcher = watch(this.preference,{persistent:false}, event=>{
          if (this.watcher === watcher && (event === "rename" || readHidden(this.preference))) revoke();
        });
        watcher.on("error",()=>{ if (this.watcher === watcher) revoke(); });
        // macOS may miss a change while the watcher starts. Check once after startup.
        setTimeout(()=>{
          if (this.watcher === watcher && readHidden(this.preference)) revoke();
        },250).unref();
      }
      return !readHidden(this.preference) || revoke();
    } catch { return revoke(); }
  }
  // While ARC backs off, look for a missing local route returning. No packets
  // leave the computer. A flapping route gets at most one extra try per minute.
  private watchReturn() {
    if (this.directCheck) return;
    let lost = false;
    const look = async () => {
      const current = this.directCheck;
      const place = await this.way().catch(() => undefined);
      if (current !== this.directCheck || this.hidden || this.signedOut) return;
      this.directCheck = setTimeout(look, LOOK_MS);
      if (place === undefined) return;
      const back = lost && !!place;
      lost = !place;
      if (back && performance.now() - this.lastNudge >= 60_000 && this.directAllowed()) {
        this.lastNudge = performance.now();
        this.session.dial();
      }
    };
    this.directCheck = setTimeout(look, 0);
  }
  private stopWatchingReturn() {
    clearTimeout(this.directCheck);
    this.directCheck = undefined;
  }
  private unwatch() {
    this.stopWatchingReturn();
    this.watcher?.close();
    this.watcher = undefined;
  }

  private show(state: ConnectionState, planned = false) {
    if (state !== "ready") {
      this.checkAfter = undefined;
      if (!planned) this.gate?.cancel();
    }
    if (state !== "connecting") {
      clearTimeout(this.deadline);
      this.deadline = undefined;
    }
    if (state === "ready") this.settle();
    // An exchange that was planned can turn into a loss, when the network changes meanwhile.
    if (this.current === state && (state !== "connecting" || !!this.shownOnline === planned)) return;
    this.shownOnline = planned || undefined;
    this.current = state;
    if (planned) this.changed(state,true);
    else this.changed(state);
  }
  private waiting(restart = false, planned = false) {
    if (restart) clearTimeout(this.deadline);
    if (!restart && this.current !== "ready" && this.current !== "hidden") return;
    this.show("connecting",planned);
    this.deadline = setTimeout(()=>this.show(this.reached ? "away" : "blocked"),PRIVATE_CONNECT_MS);
  }
  private settle() {
    clearTimeout(this.renewal);
    this.renewal = undefined;
  }
  // While the chat server is away, Tor asks every directory that may know it,
  // and then none of them again for a quarter of an hour. A new start does.
  private renew() {
    this.renewal ??= setTimeout(()=>{
      this.settle();
      if (this.child && this.place && this.session.waits()) this.end(this.child);
      else this.renew();
    },this.slow ? 2*RENEW_MS : RENEW_MS);
  }
  // Normally a way through the relays is ready within a second, so torCommand() gives each one
  // little time. On a slow network none would ever be. The greeting of the first relay takes two
  // round trips and tells which network this is. Then Tor starts anew and keeps its own time.
  private greet(done: boolean) {
    const now = performance.now(), before = this.slow;
    if (!done) { this.greeting = now; return; }
    if (this.greeting === undefined) return;
    this.slow = now-this.greeting >= SLOW_MS;
    // A sign-up has only one call. If that fails, the next one finds the new start.
    if (this.slow && !before && this.child && (!this.dialing || this.session.waits())) this.end(this.child);
  }
  report(state: ConnectionReport) {
    if (state === "online") this.signedOut = false;
    else if (this.signedOut) return;
    if (state === "signedOut") {
      this.signedOut = true;
      if (this.hidden) {
        this.settle();
        clearTimeout(this.restart);
        this.restart = undefined;
        this.show("hidden");
        return;
      }
    }
    if (!this.hidden) {
      if (state === "waiting") this.watchReturn();
      else this.stopWatchingReturn();
      const online = state === "online";
      if (online !== this.shownOnline) this.changed("direct",this.shownOnline = online);
      return;
    }
    if (!this.child) return;
    if (state === "clock") this.show("clock");
    // ARC calls its line open for minutes after the network is gone. Then only something that came in since counts.
    else if (state === "online") {
      if (this.current === "offline" && (this.gate?.heard() ?? 0) < this.lost) return;
      this.show("ready");
      // After a minute online ARC resets its retry delay to at most one
      // second. Spread the first attempts over the following minute.
      this.checkAfter ??= performance.now() + 60_000 + Math.random()*60_000;
    }
    else {
      if (this.current === "ready") this.renew();
      this.waiting();
    }
  }
  private canExchange() {
    return !this.signedOut && this.hidden && this.dialing && !!this.child && !!this.place && !this.slow && this.session.waits();
  }
  // Tor keeps the connections of a network that this computer has left and
  // gives them up only after minutes. A new start on the new one takes seconds.
  private async look() {
    if (this.signedOut) return;
    const child = this.child;
    this.listening();
    const now = child && await this.way().catch(()=>undefined);
    if (this.signedOut || !child || child !== this.child || now === undefined) return;
    const before = this.place;
    this.place = now;
    if (!now) {
      if (before !== "") this.lost = performance.now();
      if (this.current !== "damaged") this.show("offline");
      return;
    }
    if (before === undefined && this.current === "offline") this.waiting(true);
    if (before === undefined || now === before) {
      if (this.current !== "ready" || this.checkAfter === undefined || performance.now() < this.checkAfter) return;
      if (!this.canExchange()) this.gate?.cancel();
      else if (this.gate?.improve(this.session.idle())) {
        this.renew();
        this.waiting(false,true);
      }
      return;
    }
    // Long pauses belong to the network before, and so does what Tor reached there.
    if (this.reached) this.delay = 1000;
    this.reached = this.slow = false;
    this.waiting(true);
    this.end(child);
  }
  // A way through the relays can fall silent without closing, also in one direction only. ARC notices after a minute or
  // more, and a call without an answer ends the whole session after half a minute. Closed here, ARC takes a new way at once.
  unanswered() {
    if (!this.hidden || !this.child || this.current !== "ready" || !this.gate) return undefined;
    const left = Math.ceil(SILENT_MS-(performance.now()-this.gate.heard()));
    if (left > 0) return left;
    this.gate.disconnect();
    return undefined;
  }
  // Somebody who only reads asks nothing, and ARC gives a silent line two minutes and a half. New lines would come that
  // much later. So after a while without a word the server gets a small question, and one without an answer, also one of
  // ARC itself, ends the line.
  private listening() {
    if (this.current !== "ready" || !this.gate) return;
    const now = performance.now();
    if (now-(this.gate.asked() ?? now) >= SILENT_MS) this.unanswered();
    else if (now-this.gate.heard() >= QUIET_MS) this.session.ask();
  }
  private notice(line: string) {
    if (this.signedOut) return;
    if (/clock (?:is|skew)|clockskew|time is (?:too far|off by)/i.test(line)) this.show("clock");
    const step = /Bootstrapped (10|15)%/.exec(line)?.[1];
    if (step) this.greet(step === "15");
    // Bootstrap progress does not extend an outstanding connection.
    if (!/Bootstrapped 100%/.test(line)) return;
    this.reached = true;
    if (!this.dialing) return this.show("ready");
    // This network does not block Tor.
    if (this.current === "blocked") this.waiting(true);
    this.renew();
    this.session.dial();
  }

  async route(form = false): Promise<Route> {
    if (this.directAllowed()) return "direct";
    if (this.signedOut) throw offline();
    if (!this.onion) { this.show("unavailable"); throw offline(); }
    if (!form || !this.gate) this.waiting(!form && !this.dialing && this.current === "connecting");
    this.dialing ||= !form;
    const epoch = this.epoch;
    if (!this.child && !this.restart) await this.start(epoch,this.onion);
    if (epoch !== this.epoch || !this.gate || this.current === "damaged") throw offline();
    return `onion:127.0.0.1:${this.gate.port}`;
  }
  private start(epoch: number, onion: Onion) {
    if (this.starting) return this.starting;
    const cancelled = new Promise<void>(resolve=>{ this.cancelStart = resolve; });
    const timer = setTimeout(()=>{
      if (epoch !== this.epoch) return;
      this.halt();
      this.show("blocked");
    },PRIVATE_CONNECT_MS);
    const reuse = !!this.gate;
    return this.starting = Promise.race([this.boot(epoch,onion),cancelled]).catch(() => {
      if (epoch !== this.epoch) return;
      if (!reuse) { this.gate?.close(); this.gate = undefined; }
      this.show("damaged");
    }).finally(() => {
      clearTimeout(timer);
      if (epoch === this.epoch) this.starting = this.cancelStart = undefined;
    });
  }
  private async boot(epoch: number, onion: Onion) {
    await this.exited;
    if (epoch !== this.epoch) return;
    if (!this.gate) {
      const gate = await this.run.listen(onion,this.socket,()=>this.canExchange());
      if (epoch !== this.epoch) { gate.close(); return; }
      this.gate = gate;
    }
    const command = await this.run.torCommand(this.folder,this.data,this.socket,this.pin,this.slow);
    if (epoch !== this.epoch) return;
    const child = this.child = this.run.launchTor(command);
    this.launches++;
    this.place = this.greeting = undefined;
    const looking = setInterval(()=>void this.look(),LOOK_MS);
    void this.look();
    const started = performance.now();
    const lines = createInterface({input:child.stdout});
    lines.on("line",line=>{ if (child === this.child) this.notice(line); });
    lines.on("error",()=>lines.close());
    child.stdout.on("error",()=>lines.close());
    child.on("error",()=>{ if (this.child === child) this.show("damaged"); });
    this.exited = new Promise(resolve=>{
      const end = () => {
        child.off("exit",end).off("close",end);
        resolve();
        exited();
      };
      child.once("exit",end).once("close",end);
    });
    const exited = () => {
      clearInterval(looking);
      lines.close();
      if (this.child !== child) return;
      this.child = undefined;
      this.settle();
      this.gate?.disconnect();
      if (this.signedOut || this.current === "damaged") return;
      this.waiting();
      if (performance.now()-started >= 90_000) this.delay = 1000;
      this.restart = setTimeout(()=>{
        this.restart = undefined;
        void this.start(epoch,onion);
      },this.delay);
      this.delay = Math.min(30_000,this.delay*2);
    };
  }

  private end(child: ReturnType<typeof launchTor>) {
    const signal = (name: NodeJS.Signals) => {
      try { child.kill(name); } catch { /* The process may already be gone. */ }
    };
    signal("SIGTERM");
    const kill = setTimeout(()=>signal("SIGKILL"),2000);
    void this.exited?.then(()=>clearTimeout(kill));
  }
  private halt() {
    this.epoch++;
    this.settle();
    this.reached = false;
    this.cancelStart?.();
    this.starting = this.cancelStart = undefined;
    clearTimeout(this.restart);
    this.restart = undefined;
    this.delay = 1000;
    const child = this.child;
    this.child = undefined;
    if (child) this.end(child);
  }
  async retry() {
    if (this.signedOut || !this.hidden) return;
    this.halt();
    this.gate?.disconnect();
    this.waiting(true);
    return this.route(!this.dialing);
  }
  stop(keepWarning = false) {
    this.signedOut = false;
    this.unwatch();
    this.shownOnline = undefined;
    this.halt();
    this.gate?.close();
    this.gate = undefined;
    this.dialing = false;
    if (this.hidden && (!keepWarning || ["connecting","ready","offline"].includes(this.current))) this.show("hidden");
  }
  // The host must have stopped ARC and obtained any required consent.
  save(hidden: boolean) {
    this.stop();
    // Losing the write must never resume a direct session. Opting out
    // takes effect only after the native decision has been saved.
    this.show("hidden");
    saveHidden(this.preference,hidden);
    if (!hidden) this.show("direct");
  }
}
