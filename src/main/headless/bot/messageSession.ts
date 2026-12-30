import { join } from "node:path";
import { recentRoutine, WORK_MS } from "./routine.js";
import { privateFolder } from "./paths.js";
import { readPrivate, writeWhole } from "./store/lines.js";
import type { BotPaths } from "./contract.js";

// Grok uses the same conversation for a scheduled run and its owner. A run
// announces itself in market_status. Save this before dispatch, including on
// a slow or failed first call. Model arguments can only restrict access.
export class MessageSession {
  private calls = new Map<string, number>();
  private waits = new Map<string, { cancel: AbortController; name?: string }>();
  private readonly path: string;
  constructor(private readonly paths: BotPaths) {
    this.path = join(paths.home, "messages", "routine.json");
  }
  private mark() {
    privateFolder(join(privateFolder(this.paths.home), "messages"));
    writeWhole(this.path, JSON.stringify(Date.now()));
  }
  // The background part can extend a routine when it is working on an order.
  // Never open the event writer from a connector. A partial write is busy.
  // Grok can give a running routine another conversation id between calls.
  private inBackground(): boolean {
    const data = readPrivate(this.paths.events);
    if (!data) return false;
    const prefix = "routine_goes:", now = Date.now();
    return data.split("\n").some(raw => {
      if (!raw.includes(prefix)) return false;
      const row = JSON.parse(raw);
      if (row.type !== "run" || row.what !== "routine_goes" ||
          typeof row.key !== "string" || !row.key.startsWith(prefix)) return false;
      const end = Number(row.key.slice(row.key.lastIndexOf(":") + 1));
      const until = end * 60_000;
      return !Number.isSafeInteger(end) || (until > now && until <= now + WORK_MS + 60_000);
    });
  }
  private active = 0;
  routine() {
    this.mark();
    this.active++;
    return () => { this.active--; this.mark(); };
  }
  running(_session: string) {
    return this.active > 0 || recentRoutine(this.path, Date.now()) || this.inBackground();
  }
  begin(session: string, action: string, signal: AbortSignal, target?: string) {
    const stopping = action === "stop" || action === "block";
    const name = target?.replace(/^@/, "").toLowerCase();
    const waiting = this.waits.get(session);
    if (waiting && stopping && (name === undefined || name === waiting.name))
      waiting.cancel.abort();
    if (this.calls.has(session) && !stopping) return;
    this.calls.set(session, (this.calls.get(session) ?? 0) + 1);
    const cancel = new AbortController();
    const call = { cancel, name };
    if (action === "wait") this.waits.set(session, call);
    return {
      waitingFor: (contact: string) => { call.name = contact; },
      signal: AbortSignal.any([signal, cancel.signal, AbortSignal.timeout(50_000)]),
      end: () => {
        if (this.waits.get(session) === call) this.waits.delete(session);
        const left = this.calls.get(session)! - 1;
        if (left) this.calls.set(session, left);
        else this.calls.delete(session);
      }
    };
  }
}
