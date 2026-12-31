import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { TextDecoder } from "node:util";

export type Pins = { arc: string; descriptor: string };
export type Route = "direct" | `onion:127.0.0.1:${number}`;
export function knownRoute(value: unknown): value is Route {
  if (value === "direct") return true;
  const port = typeof value === "string" && /^onion:127\.0\.0\.1:([1-9]\d{0,4})$/.exec(value);
  return !!port && +port[1] <= 65535;
}

export type ConnectionReport = "online" | "waiting" | "clock" | "signedOut";
export type Setup = {
  path: string; home: string; pins: Pins;
  previous?: string; relay?: string;
  directAllowed?: () => boolean;
  transport?: () => number;
  report?: (state: ConnectionReport) => void;
  /** A call or a sent line waits for the relay. Says in how many milliseconds a waiting call has to ask again. */
  unanswered?: () => number | undefined;
};
export type Method =
  | "settings"
  | "change_settings"
  | "connect"
  | "stay_connected"
  | "status"
  | "account"
  | "create_account"
  | "recover_with_password"
  | "delete_account"
  | "change_account_setting"
  | "account_settings"
  | "identity" | "expect_identity"
  | "find_person"
  | "nicknames"
  | "forget_chat"
  | "open_chat"
  | "chats"
  | "chat"
  | "person"
  | "look_up" | "accept_identity" | "delete_message"
  | "set_verified"
  | "send"
  | "unsent"
  | "messages"
  | "unread"
  | "mark_read"
  | "retention"
  | "set_retention";
export interface Session {
  /** No outstanding call, no queued or sending text in any chat, and no line written or received for a while. */
  readonly idle?: boolean;
  call(method: Method, params?: Record<string, unknown>): Promise<unknown>;
  /** A new status read invalidates the last login check until a current answer or event arrives. */
  readonly authenticated?: boolean;
  /** Has the server answer something small. Nobody waits for it, so a late answer ends nothing. */
  ask?(): void;
  stop(): void;
  readonly exited?: Promise<void>;
}
export class SafeError extends Error {}
export class SendRefused extends SafeError {
  constructor() { super("Messages is busy. Try again later."); }
}
export class IdentityDiffers extends SafeError {
  readonly code = "IDENTITY_DIFFERS";
  constructor(message = "This account does not match the contact code. Nothing was sent.") { super(message); }
}
export class SignupBusy extends SafeError {
  constructor() { super("Too many new accounts right now. Choose Finish setup again in a few minutes."); }
}
export class LoginRefused extends SafeError {
  constructor() { super("Sign-in was refused. Check the name and code from your other computer."); }
}
export class NameTaken extends SafeError {
  constructor() { super("That login name is taken. Choose another name."); }
}
const lost = () => new SafeError("No confirmation. Check the conversation before trying again.");
const bad = () => new SafeError("The installed messaging files could not be verified.");
const MAX = 4 * 1024 * 1024;
// A line written while the connection changes would wait for the new one. Nobody writes for this long before that.
const PAUSE_MS = 20_000;
const NAME = "inbox";

export async function check(path: string, hash: string, executable = false): Promise<void> {
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.mode & 0o022 ||
    (executable && !(stat.mode & 0o111)) ||
    stat.size > 200 * 1024 * 1024 ||
    (await realpath(path)) !== path
  )
    throw bad();
  const actual = createHash("sha256");
  for await (const chunk of createReadStream(path)) actual.update(chunk);
  if (actual.digest("hex") !== hash) throw bad();
}

export async function privateDirectory(home: string): Promise<void> {
  try {
    await mkdir(home, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const stat = await lstat(home);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    (await realpath(home)) !== home
  ) {
    throw new SafeError("Messages needs a private profile directory.");
  }
}

export async function inspect(setup: Setup): Promise<void> {
  const { path, pins, home } = setup;
  try {
    if (!isAbsolute(path) || !isAbsolute(home)) throw bad();
    const dir = await lstat(path);
    if (!dir.isDirectory() || dir.mode & 0o022) throw bad();
    await Promise.all([check(join(path, "arc"), pins.arc, true), check(join(path, "relay.txt"), pins.descriptor)]);
    // Validate the private root before creating a descriptor's directory under it.
    const root = dirname(home);
    if ((await realpath(dirname(root))) !== dirname(root)) throw bad();
    await privateDirectory(root);
    await privateDirectory(home);
  } catch (e) {
    throw e instanceof SafeError ? e : bad();
  }
}

function launch(setup: Setup, args: string[]): ChildProcessWithoutNullStreams {
  const child = spawn(
    join(setup.path, "arc"),
    ["--profiles", setup.home, "--passphrase-file", "/dev/stdin", ...args],
    {
      env: { HOME: setup.home, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      cwd: setup.home,
      stdio: "pipe",
      shell: false,
    },
  );
  // Diagnostics can include local paths or input. Never pipe them to Desktop logs.
  child.stderr.on("error", () => {}).resume();
  return child;
}

type Child = ChildProcessWithoutNullStreams;

function write(child: Child, line: string, failed: () => void): void {
  const bytes = Buffer.from(line + "\n");
  try {
    child.stdin.write(bytes, (err) => {
      bytes.fill(0);
      if (err) failed();
    });
  } catch {
    bytes.fill(0);
    failed();
  }
}

function terminate(child: Child): void {
  child.stdin.destroy();
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGKILL");
  } catch {
    // Still release pending calls if the process vanished during shutdown.
  }
}

function createProfile(setup: Setup, secret: string, abort: AbortSignal, route: Route, allowed: () => boolean): Promise<void> {
  const child = launch(setup, ["profile", "create", NAME, "--relay", join(setup.path, "relay.txt"), "--route", route]);
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(stop, 25000);
    function finish(success: boolean): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      abort.removeEventListener("abort", stop);
      if (success) resolve();
      else {
        reject(new SafeError("Could not create a new profile. If it already exists, unlock it."));
        terminate(child);
      }
    }
    function stop(): void {
      finish(false);
    }
    abort.addEventListener("abort", stop, { once: true });
    child.on("error", stop);
    child.stdin.on("error", stop);
    child.stdout.on("error", stop);
    child.once("close", (code) => finish(code === 0));
    child.stdout.resume();
    if (abort.aborted || !allowed()) return stop();
    write(child, secret, stop);
    if (!done) child.stdin.end();
  });
}

export async function start(
  setup: Setup,
  secret: string,
  create: boolean,
  abort: AbortSignal,
  onEvent: (kind: string, chat?: number) => void,
  route: Route,
): Promise<Session> {
  if (!knownRoute(route)) throw bad();
  const allowed = () => {
    if (route !== "direct") return true;
    try { return setup.directAllowed?.() === true; }
    catch { return false; }
  };
  await inspect(setup);
  abort.throwIfAborted();
  if (!allowed()) throw bad();
  if (create) await createProfile(setup, secret, abort, route, allowed);
  abort.throwIfAborted();
  if (create && !allowed()) throw bad();
  const child = launch(setup, ["--profile", NAME, "session"]);
  return new Promise<Session>((ready, fail) => {
    let next = 0,
      closed = false,
      started = false,
      asking = false,
      line = "";
    let authenticated = false;
    let statusRevision = 0, afterSend = 0, waiting = true, lastLine = -Infinity;
    const receipts = new Set<NodeJS.Timeout>();
    const pending = new Map<number, (ok: boolean, value?: unknown) => void>();
    const timer = setTimeout(stop, 25000);
    function stop(): void {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      abort.removeEventListener("abort", stop);
      line = "";
      terminate(child);
      for (const finish of pending.values()) finish(false);
      pending.clear();
      for (const check of receipts) clearTimeout(check);
      receipts.clear();
      if (started) onEvent("closed");
      else fail(new SafeError("Could not unlock this profile. Check your passphrase and the installed client."));
    }
    const session: Session = {
      get authenticated() { return !closed && authenticated; },
      get idle() { return !closed && !pending.size && !waiting && performance.now()-lastLine >= PAUSE_MS; },
      stop,
      exited: new Promise<void>(resolve => child.once("close", () => resolve())),
      call(method, params = {}) {
        if (!closed && !allowed()) stop();
        // stop() ends earlier writes as uncertain. This one never left.
        if (closed || pending.size >= 8) return Promise.reject(method === "send" ? new SendRefused() : lost());
        if (method === "send") lastLine = performance.now();
        return new Promise((resolve, reject) => {
          const id = ++next;
          if (method === "status") authenticated = false;
          const revision = method === "status" ? ++statusRevision : undefined;
          const transport = method === "status" ? setup.transport?.() : undefined;
          // Terminate on an uncertain reply. Never issue the operation again.
          // ARC handles connection retries within its transport deadline.
          // stay_connected only schedules that work. send queues locally.
          const dialing = route !== "direct" &&
            ["connect", "create_account", "recover_with_password", "delete_account"].includes(method);
          const deadline = setTimeout(stop, dialing ? 120_000 : 30_000);
          let silent: ReturnType<typeof setTimeout> | undefined;
          const listen = (after: number) => {
            silent = setTimeout(() => {
              if (silent) receipts.delete(silent);
              silent = undefined;
              const again = closed ? undefined : setup.unanswered?.();
              // Something else came in meanwhile. A sent line may have its receipt by then, a call that still waits has nothing.
              if (again && pending.has(id)) listen(again);
            }, after);
            silent.unref();
          };
          if (route !== "direct" && !dialing) listen(12_000);
          pending.set(id, (ok, value) => {
            pending.delete(id);
            clearTimeout(deadline);
            // send only queues a line. Its receipt comes from the relay. A refused one was never queued.
            if (method === "send" && ok && silent) receipts.add(silent);
            else clearTimeout(silent);
            if (ok) {
              // send only queues locally. Only a chat list requested after
              // that answer can establish that all receipts have arrived.
              if (method === "send") { afterSend = next; waiting = true; }
              if (method === "chats" && id > afterSend)
                waiting = !Array.isArray(value) || value.some(chat => chat?.waiting !== 0);
              if (revision === statusRevision && transport === setup.transport?.()) reportStatus(value);
              resolve(value);
            }
            else if (value && typeof value === "object" && "code" in value && value.code === "IDENTITY_DIFFERS")
              reject(new IdentityDiffers());
            else if (method === "send" && value && typeof value === "object" &&
              "code" in value && (value.code === "LIMIT" || value.code === "BUSY") &&
              "retry" in value && (value.retry === "never" || value.retry === "later"))
              reject(new SendRefused());
            else if (method === "create_account" && value && typeof value === "object" &&
              "code" in value && (value.code === "BUSY" || value.code === "LIMIT" ||
                // ARC wraps a busy reply after the final signup step. The
                // account may exist. Never infer this from a timeout alone.
                (value.code === "TIMED_OUT" && "retry" in value && value.retry === "unknown" &&
                  "detail" in value && value.detail === "the relay is too busy now, and it is not certain whether it was done")))
              reject(new SignupBusy());
            else if (method === "create_account" && value && typeof value === "object" &&
              "code" in value && value.code === "CONFLICT" && "retry" in value && value.retry === "never")
              reject(new NameTaken());
            else if (method === "recover_with_password" && value && typeof value === "object" &&
              "code" in value && value.code === "LOGIN_REFUSED" && "retry" in value && value.retry === "never")
              reject(new LoginRefused());
            else if (method === "find_person" || method === "look_up")
              // A lookup changes nothing, so its refusal is never uncertain.
              reject(new SafeError(value && typeof value === "object" && "code" in value && value.code === "NOT_FOUND"
                ? "No account found with that name or ID, or this person accepts messages only from contacts. Check the spelling."
                : "Could not look that up. Check your connection and try again."));
            else reject(lost());
          });
          write(child, JSON.stringify({ id, method, params }), stop);
        });
      },
      // "Whom does this client watch?" Nobody. The server answers that from memory.
      ask() {
        if (closed || asking || !allowed()) return;
        const id = ++next;
        asking = true;
        pending.set(id, () => { pending.delete(id); asking = false; });
        write(child, JSON.stringify({ id, method: "plain_watched", params: {} }), stop);
      },
    };
    function reportStatus(value: unknown) {
      const state = value as { status?: string; has_chats?: boolean; error?: {code?: unknown; retry?: unknown} } | null;
      authenticated = state?.status === "online";
      if (authenticated && state?.has_chats === true) setup.report?.("online");
      else if (state?.status === "off" && state.error?.code === "LOGIN_REFUSED" && state.error.retry === "never")
        setup.report?.("signedOut");
      else setup.report?.("waiting");
    }
    function receive(raw: string): void {
      const row = JSON.parse(raw);
      if (!row || typeof row !== "object" || Array.isArray(row)) return stop();
      if (started) {
        const error = row.error;
        if (route !== "direct" && error?.code === "TLS_FAILED" && typeof error.detail === "string" && error.detail.includes("clock")) {
          statusRevision++;
          authenticated = false;
          setup.report?.("clock");
        } else if (row.event === "status") {
          statusRevision++;
          reportStatus(row);
        }
      }
      if ("event" in row && ("id" in row || "result" in row || typeof row.event !== "string")) return stop();
      if (!started) {
        if (row.event !== "ready" || row.profile !== NAME || "error" in row) return stop();
        started = true;
        clearTimeout(timer);
        ready(session);
      } else if (typeof row.event === "string") {
        if (row.event === "ready" || row.event === "closed" || (row.event === "status" && row.status === "closed"))
          return stop();
        if (row.event === "message") lastLine = performance.now();
        if (row.event === "message" && typeof row.chat === "number") onEvent(row.event, row.chat);
        else onEvent(row.event);
      } else {
        const finish = pending.get(row.id);
        if (!finish || ("result" in row) === ("error" in row)) return stop();
        finish("result" in row, "result" in row ? row.result : row.error);
      }
    }
    abort.addEventListener("abort", stop, { once: true });
    child.on("error", stop);
    child.once("exit", stop);
    child.once("close", stop);
    child.stdin.on("error", stop);
    child.stdin.once("close", stop);
    child.stdout.on("error", stop);
    child.stdout.once("end", stop);
    child.stdout.once("close", stop);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    child.stdout.on("data", (chunk: Buffer) => {
      if (closed) return;
      try {
        line += decoder.decode(chunk, { stream: true });
        let end: number;
        while (!closed && (end = line.indexOf("\n")) >= 0) {
          if (end > MAX) return stop();
          const item = line.slice(0, end);
          line = line.slice(end + 1);
          receive(item);
        }
        if (line.length > MAX) stop();
      } catch {
        stop();
      }
    });
    if (abort.aborted || !allowed()) return stop();
    write(child, secret, stop);
  });
}
