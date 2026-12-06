import { execFile, spawn } from "node:child_process";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { channel } from "node:diagnostics_channel";
import { basename, dirname, join, normalize } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { Socket } from "node:net";
import { createInterface } from "node:readline";

export interface WalletProcess {
  stop(): Promise<boolean>;
  release(): void | Promise<void>;
}
export interface WalletPeer {
  pid: number;
  generation: string;
  socket: string;
  connection?: Socket;
  lock: string;
}
export interface WalletProcessTarget extends WalletPeer {
  until: number;
  grace: number;
}
export interface PinnedWallet {
  readonly closed: boolean;
  bind(target: WalletProcessTarget, signal: AbortSignal): Promise<WalletProcess>;
  close(): Promise<void>;
}

/** Capture the socket the pinned wallet client creates synchronously. The
 * subscription ends before authentication awaits any I/O. */
export function walletConnection<T>(open: () => T): { result: T; socket?: Socket } {
  const connecting = channel("net.client.socket");
  let socket: Socket | undefined;
  const observe = (event: unknown) => {
    const candidate = (event as { socket?: unknown }).socket;
    if (candidate instanceof Socket) socket ??= candidate;
  };
  connecting.subscribe(observe);
  try { const result = open(); return { result, socket }; }
  finally { connecting.unsubscribe(observe); }
}

type SessionLauncher = (program: string, args: string[]) => Promise<{ pid: number; remove: () => Promise<void> }>;

const launchGuard: SessionLauncher = async (program, args) => {
  const name = "ai.tetsuo.agenc-wallet-pin." + randomUUID();
  const domain = "gui/" + process.getuid!();
  const folder = mkdtempSync(join(tmpdir(), "wallet-guard-"));
  const file = join(folder, name + ".plist");
  const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const run = promisify(execFile);
  const remove = async () => { await run("/bin/launchctl", ["bootout", domain + "/" + name], { timeout: 15000 }).catch(() => {}); };
  try {
    writeFileSync(file, `<plist version="1.0"><dict><key>Label</key><string>${name}</string>
      <key>RunAtLoad</key><true/><key>ProgramArguments</key><array>
      ${[program, ...args].map(s => "<string>" + xml(s) + "</string>").join("")}
      </array></dict></plist>`, { mode: 0o600 });
    await run("/bin/launchctl", ["bootstrap", domain, file], { timeout: 15000 });
    const until = Date.now() + 10000;
    do {
      const shown = await run("/bin/launchctl", ["print", domain + "/" + name], { timeout: 3000 });
      const pid = Number(/^\s*pid = (\d+)\s*$/m.exec(shown.stdout)?.[1]);
      if (Number.isSafeInteger(pid) && pid > 1) return { pid, remove };
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < until);
    throw new Error("Wallet process guard did not start.");
  } catch (error) {
    await remove();
    throw error;
  } finally { rmSync(folder, { recursive: true, force: true }); }
};

/** Retain a kernel handle while the wallet still accepts connections. */
export async function pinWalletProcess(program: string, peer: WalletPeer, inSession: SessionLauncher = launchGuard): Promise<PinnedWallet> {
  const fd = openSync(peer.lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || stat.size > 32n || stat.dev + "-" + stat.ino !== peer.generation ||
        Number(readFileSync(fd, "ascii")) !== peer.pid) throw new Error("Wallet changed.");
    const guard = spawn(program, [String(peer.pid), peer.socket, peer.lock, ...(peer.connection ? ["peer"] : [])],
      { stdio: ["pipe", "pipe", "ignore", fd, peer.connection ?? "ignore"] });
    const lines = createInterface({ input: guard.stdout! })[Symbol.asyncIterator]();
    let closed = false;
    const gone = new Promise<boolean>(resolve => {
      guard.once("error", () => resolve(false));
      guard.once("close", code => resolve(code === 0));
    }).finally(() => { closed = true; });
    guard.stdin!.on("error", () => {});
    const end = () => { if (!guard.stdin!.writableEnded) guard.stdin!.end(); };
    const close = async () => { end(); await gone; };
    const expectLine = async (word: string) => {
      if ((await lines.next()).value !== word) throw new Error("Wallet process unavailable.");
    };
    let first = (await lines.next()).value;
    if (typeof first === "string" && first.startsWith("session ")) {
      try {
        const socket = normalize(first.slice(8));
        const folder = dirname(socket);
        if (basename(socket) !== "peer" || !/^agenc-pin-[a-zA-Z0-9]{6}$/.test(basename(folder)) ||
            ![tmpdir(), "/tmp"].includes(dirname(folder))) throw new Error("Invalid wallet guard socket.");
        const { pid, remove } = await inSession(program, ["--in-session", socket, String(peer.pid), peer.socket, peer.lock,
          ...(peer.connection ? ["peer"] : [])]);
        guard.stdin!.write("P " + pid + "\n");
        void gone.then(remove).catch(() => {});
        first = (await lines.next()).value;
      } catch (error) { end(); throw error; }
    }
    if (first !== "bound") { end(); throw new Error("Wallet process unavailable."); }
    let busy = false;
    return { get closed() { return closed; }, close, async bind(target, signal) {
      signal.throwIfAborted();
      if (busy || target.generation !== peer.generation || target.pid !== peer.pid) throw new Error("Wallet changed.");
      busy = true;
      const limit = Math.max(1, target.until - Date.now());
      const grace = Math.min(target.grace, Math.max(1, limit - Math.min(1000, Math.ceil(limit / 4))));
      let committed = false;
      let releasing = false;
      const cancel = () => {
        if (!releasing && !committed && !guard.stdin!.writableEnded) {
          releasing = true;
          guard.stdin!.write("R\n");
        }
      };
      signal.addEventListener("abort", cancel, { once: true });
      const detach = () => signal.removeEventListener("abort", cancel);
      try {
        guard.stdin!.write("C " + grace + " " + limit + "\n");
        await expectLine("ready");
      } catch (error) { detach(); await close(); throw error; }
      const release = async () => {
        try {
          if (committed || guard.stdin!.writableEnded) { await gone; return; }
          cancel();
          await expectLine("released");
        } finally { detach(); busy = false; }
      };
      if (signal.aborted) { await release(); signal.throwIfAborted(); }
      return { release, stop() {
        if (signal.aborted || Date.now() >= target.until) return Promise.resolve(false);
        committed = true;
        guard.stdin!.end("X\n");
        return gone;
      } };
    } };
  } finally { closeSync(fd); }
}

export async function bindWalletProcess(program: string, target: WalletProcessTarget, signal: AbortSignal): Promise<WalletProcess> {
  const pin = await pinWalletProcess(program, target);
  try {
    const acquired = await pin.bind(target, signal);
    return { stop: acquired.stop, release: async () => { try { await acquired.release(); } finally { await pin.close(); } } };
  } catch (error) { await pin.close(); throw error; }
}
