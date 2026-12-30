/** The background part's side of the channel. Who may ask what is decided here and, for money, in the wallet service. */
import { chmodSync, existsSync, lstatSync, unlinkSync } from "node:fs";
import { createServer } from "node:net";
import { answerOf } from "../answers.js";
import { BotFailure, CONTRACT_VERSION, type BotPaths, type ChannelMethod, type ClientRole, type ErrorWord } from "../contract.js";
import { COMMAND } from "../words.js";
import { MAX_LINE, openSocket, SOCKETS_REFUSED, socketLink, watchMailboxes, type Link } from "./link.js";

export interface Caller { readonly id: number; readonly role: ClientRole; readonly signal: AbortSignal }
export type Handle = (caller: Caller, method: ChannelMethod, params: Record<string, unknown>) => Promise<unknown>;

/** A connector passes on what a chat asks. It never gets further than this. */
const FOR_CONNECTORS: readonly ChannelMethod[] = ["status", "tool.call", "news", "notice.shown", "money.ready"];
const FOR_COMMANDS: readonly ChannelMethod[] = ["status", "stop", "limits.off", "limits.get", "events.since"];

export function allowed(role: ClientRole, method: string): boolean {
  return role === "owner" || (role === "connector" ? FOR_CONNECTORS : FOR_COMMANDS).includes(method as ChannelMethod);
}

const MAX_CALLS = 16;
const HELLO_MS = 5_000;
let ids = 0;

function talk(link: Link, handle: Handle, onRole: (role: ClientRole, open: boolean) => void): void {
  const ended = new AbortController();
  let caller: Caller | null = null;
  let calls = 0;
  const timer = setTimeout(() => { if (!caller) link.end(); }, HELLO_MS);
  link.onEnd(() => {
    clearTimeout(timer);
    if (ended.signal.aborted) return;
    ended.abort();
    if (caller) onRole(caller.role, false);
  });
  const answer = (value: unknown) => {
    const line = JSON.stringify(value);
    if (Buffer.byteLength(line) < MAX_LINE) link.send(line);
    else link.send(JSON.stringify({ id: (value as { id: unknown }).id, ok: false,
      e: { error: "failed", message: "That answer is too long.", again: "never" } }));
  };
  link.onLine(line => {
    let message: Record<string, unknown>;
    try { message = JSON.parse(line) as Record<string, unknown>; } catch { return link.end(); }
    if (!message || typeof message !== "object") return link.end();
    if (!caller) {
      const role = message.as as ClientRole;
      if (message.hello !== 1 || !["connector", "owner", "cli"].includes(role)) return link.end();
      if (message.v !== CONTRACT_VERSION) {
        // A chat or a window that began before an update still runs the old program. Stopping the new version would not help it.
        const old = typeof message.v === "number" && message.v < CONTRACT_VERSION;
        answer({ hello: 1, ok: false, e: { error: "failed", again: "never", message: !old ? `Another version of AgenC is running. Stop it: ${COMMAND} stop`
          : `AgenC was updated. ${role === "owner" ? "Close this window and open the AgenC screen again." : "Start a new chat to go on."}` } });
        return link.end();
      }
      clearTimeout(timer);
      caller = { id: ++ids, role, signal: ended.signal };
      onRole(role, true);
      return answer({ hello: 1, ok: true, v: CONTRACT_VERSION });
    }
    const { id, m: method, p: params } = message;
    if (typeof id !== "number" || typeof method !== "string") return link.end();
    const refuse = (error: ErrorWord, text: string, again = "never") => answer({ id, ok: false, e: { error, message: text, again } });
    if (!allowed(caller.role, method)) return refuse("bad_input", "That is only possible on the AgenC screen.");
    if (calls >= MAX_CALLS) return refuse("busy", "Too many requests at once. Try again.", "now");
    calls++;
    void handle(caller, method as ChannelMethod, (params && typeof params === "object" ? params : {}) as Record<string, unknown>)
      .then(result => answer({ id, ok: true, r: result ?? {} }), (error: unknown) => {
        // What the wallet service refuses, it refuses in words a person can act on: too little money, no network, a quote that ran out.
        const { ok: _, ...e } = answerOf(error);
        answer({ id, ok: false, e });
      }).finally(() => { calls--; });
  });
}

export interface ChannelServer { close(): Promise<void>; count(role: ClientRole): number; sockets: boolean }

export async function serveChannel(paths: BotPaths, handle: Handle, log: (line: string) => void = () => {}): Promise<ChannelServer> {
  const open = { connector: 0, owner: 0, cli: 0 };
  const links = new Set<Link>();
  const accept = (link: Link) => {
    links.add(link);
    link.onEnd(() => links.delete(link));
    talk(link, handle, (role, there) => { open[role] += there ? 1 : -1; });
  };
  const server = createServer(socket => accept(socketLink(socket)));
  let sockets = true;
  if (existsSync(paths.socket)) {
    // The lock says that no other background part runs, so this is left over. Never remove anything but a socket.
    if (!lstatSync(paths.socket).isSocket()) throw new BotFailure("failed", `${paths.socket} is in the way. Remove it first.`);
    const other = await openSocket(paths.socket, 500).catch(() => null);
    other?.destroy();
    if (other) throw new BotFailure("busy", "AgenC is already running.");
    unlinkSync(paths.socket);
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", (error: NodeJS.ErrnoException) => {
      if (!SOCKETS_REFUSED.has(error.code ?? "")) return reject(error);
      sockets = false;
      log("local sockets are refused here, only the mailbox is open");
      resolve();
    });
    server.listen(paths.socket, () => { chmodSync(paths.socket, 0o600); resolve(); });
  });
  const stopLooking = watchMailboxes(paths.box, accept);
  return {
    sockets,
    count: role => open[role],
    async close() {
      stopLooking();
      for (const link of links) link.end();
      if (sockets) await new Promise<void>(resolve => { server.close(() => resolve()); server.unref(); setTimeout(resolve, 1_500).unref(); });
    },
  };
}
