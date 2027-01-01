import { replaceFileSync } from "./replaceFile.js";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MESSAGE_TOOL_NAMES } from "./messageToolNames.js";
import { takeLock } from "./headless/bot/background/lock.js";
import { LOST, NO_AUTOMATION } from "../shared/chatRefusals.js";

export const WALLET_OFF = "Open a new chat to use your wallet.";
export const WALLET_USED = "Open a new chat to let an agent talk with others.";
export { LOST };
export const SEND_ONLY = "You can only send once because this agent can access private files or keys.";
export const ASK_ONLY = "This chat can only use Ask or Plan mode.";
export const CORE_NOTICE = "After this turn, this agent can only talk here and search Market. No files, no commands, no wallet.";
export const NO_COMMANDS = "This chat can only use Messages and public Market search. Open a new chat for files or commands.";
export const LIMIT_FAILED = "AgenC could not limit this chat. Nothing was allowed. Open a new chat and try again.";
const unavailable = "AgenC could not save this chat's permissions. Try again.";
type Mark = "messages" | "wallet";
export type Entry = Mark | "lost";

// Only these actions have a route without a private connection. Even
// market_inquiry select reads agents.self. Never trust a read-only hint.
export function publicMarket(tool: string, action: unknown) {
  return tool === "market_find" || tool === "market_open_tasks" || (tool === "market_inquiry" && action === "list");
}
export function conversationTool(tool: string, action: unknown) {
  return MESSAGE_TOOL_NAMES.some(name => name === tool) || publicMarket(tool, action);
}

// Desktop imports selected files outside the launcher.
export function privateFolders(profile: string, coreHome = process.env.AGENC_HOME) {
  const home = homedir();
  const uid = process.getuid?.() ?? 0;
  const folders = [profile, coreHome, join(home, ".agenc"), join(home, ".agenc-market"), process.env.AGENC_MARKET_HOME,
    join(home, ".local/share/agenc-wallet"), join(home, ".config/solana"), join(home, ".config/agenc-keys"),
    join(home, ".local/share/keyrings"), join(home, "Library/Keychains"), "/Library/Keychains",
    join(tmpdir(), "agenc-desktop-wallet-" + uid), join(tmpdir(), "agenc-wallet-" + uid), join(tmpdir(), "agenc-market-" + uid)];
  return [...new Set(folders.filter((folder): folder is string => !!folder))];
}

const key = (id: string) => createHash("sha256").update(id).digest("hex");

function readLog(path: string) {
  try { return readFileSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

// Setup can create the relay folder on upgrade. Only a profile has a seal
// or a key. Check their presence without opening them or using the keychain.
function hasMessagesProfile(userData: string) {
  const root = join(userData, "private-messages");
  if (!lstatSync(root, { throwIfNoEntry: false })) return false;
  return readdirSync(root, { withFileTypes: true }).some(entry => entry.isDirectory() &&
    ["desktop.sealed", join("inbox", "key")].some(name => lstatSync(join(root, entry.name, name), { throwIfNoEntry: false })?.isFile()));
}

// The instance lock covers just one settings folder. Two profiles can
// share Core, so also serialize repairs, appends and rollback in its home.
class ChatWallet {
  private marks = new Map<string, Entry>();
  private created = new Map<string, number>();
  private children = new Map<string, Set<string>>();
  private inherited = new Map<string, Entry>();
  private cards = new Map<string, AbortController>();
  private began = Date.now();
  private repaired = 0;
  private ready = false;
  private length = 0;
  private version?: string;
  changed?: () => void;
  saveRecords?: (ids: Iterable<string>, mark: Entry) => boolean;

  constructor(private readonly file?: string, private readonly copy = "") {
    this.load();
  }

  private copyVersion() {
    const stat = lstatSync(this.copy, { bigint: true, throwIfNoEntry: false });
    if (!stat) return;
    if (!stat.isFile() || stat.nlink !== 1n) throw Error(unavailable);
    return `${stat.ino}:${stat.size}:${stat.ctimeNs}`;
  }

  private load() {
    if (!this.file) return !process.versions.electron;
    let unlock;
    try {
      if (this.ready && this.version === this.copyVersion()) return true;
      this.ready = false;
      const copy = this.copy;
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      mkdirSync(dirname(copy), { recursive: true, mode: 0o700 });
      unlock = takeLock(copy + ".lock");
      if (!unlock) return false;
      // A torn final row is indistinguishable from damage to a previously
      // committed row. Keep two independent copies of these hashes and
      // decisions. A first upgrade can start with just the original log.
      const previous = this.file + ".copy";
      const legacy = realpathSync(dirname(this.file)) === realpathSync(dirname(copy)) ? undefined : readLog(previous);
      const backup = this.copyVersion() ? readLog(copy) : undefined;
      const primary = readLog(this.file);
      const copies = [backup, primary, legacy].filter(b => b !== undefined);
      // A damaged pre-upgrade file has no independent intact last row.
      // Unknown chats from before repair must not default to wallet access.
      let damaged = copies.length > 0 && copies.every(b => b.at(-1) !== 10);
      let began = 0, body = "";
      const marks = new Map<string, Entry>();
      const merge = (hash: string, mark: Entry, source?: Buffer) => {
        const prior = marks.get(hash);
        if (prior && prior !== mark) {
          if (source && prior !== "lost" && mark !== "lost") damaged = true;
          mark = "lost";
        }
        // Keep the shared journal in order, even a choice later closed by
        // a lost row. Add only missing decisions from the other sources.
        if ((source && source === backup) || prior !== mark) body += hash + " " + mark + "\n";
        marks.set(hash, mark);
      };
      for (const source of copies) {
        if (source !== backup && backup?.equals(source)) continue;
        const rows = source.subarray(0, source.lastIndexOf(10) + 1).toString().split("\n");
        rows.pop();
        let header: string | undefined;
        for (const row of rows) {
          const dates = /^began (\d{1,15}) repaired (\d{1,15})$/.exec(row);
          if (dates && Number(dates[1]) > 0 && (!header || header === row)) {
            // Different profiles can have started their journals at different times.
            began = Math.max(began, Number(dates[1]));
            this.repaired = Math.max(this.repaired, Number(dates[2]));
            header = row;
            continue;
          }
          const match = /^([0-9a-f]{64}) (messages|wallet|lost)$/.exec(row);
          if (!match) { damaged = true; continue; }
          merge(match[1]!, match[2] as Entry, source);
        }
      }
      if (!began && (copies.length || hasMessagesProfile(dirname(this.file)))) damaged = true;
      if (began) this.began = began;
      if (damaged) this.repaired = Date.now();
      // Include connected chat records and never forget a decision already
      // seen by this process if a backup replaces the files while it runs.
      for (const [hash, mark] of this.marks) merge(hash, mark);
      const text = Buffer.from(`began ${this.began} repaired ${this.repaired}\n` + body);
      // Keep the original in place until the replacement is durable.
      for (const path of [this.file, copy]) {
        if (path === this.file && !damaged && primary?.equals(text)) continue;
        if (path === copy && backup?.equals(text) &&
            (process.platform === "win32" || (lstatSync(copy).mode & 0o777) === 0o600)) continue;
        const tmp = path + "." + randomUUID();
        let saved: string | undefined;
        try {
          writeFileSync(tmp, text, { flag: "wx", mode: 0o600, flush: true });
          if (damaged && path === this.file && primary?.length) {
            const name = path + ".damaged-" + randomUUID();
            linkSync(path, name);
            saved = name;
          }
          replaceFileSync(tmp, path);
        } catch (error) {
          // The original still exists. Do not leave a new pair of files
          // on each failed attempt to repair it.
          try { unlinkSync(tmp); } catch { /* No temporary file. */ }
          if (saved) try { unlinkSync(saved); } catch { /* Best effort. */ }
          throw error;
        }
      }
      this.length = text.length;
      if (process.platform !== "win32") for (const folder of [dirname(this.file), dirname(copy)]) {
        const dir = openSync(folder, "r");
        try { fsyncSync(dir); } finally { closeSync(dir); }
      }
      if (legacy) unlinkSync(previous);
      this.marks = marks;
      this.version = this.copyVersion();
      this.ready = true;
      return true;
    } catch { return false; } // A temporary storage error is retried on the next step.
    finally { unlock?.(); }
  }

  // A revived runtime can be younger than its conversation.
  remember(id: string, createdAt?: string, record?: Entry) {
    const parsed = Date.parse(createdAt ?? "") || 0;
    const at = parsed > Date.now() ? 0 : parsed;
    this.created.set(id, Math.min(this.created.get(id) ?? at, at));
    if (record !== undefined) {
      const hash = key(id), prior = this.marks.get(hash);
      if (prior === record) return;
      this.marks.set(hash, prior || (record !== "messages" && record !== "wallet") ? "lost" : record);
      this.ready = false;
    }
  }

  state(id: string) {
    if (!id || typeof id !== "string" || !this.load()) return "unavailable";
    const mark = this.inherited.get(id) ?? this.marks.get(key(id));
    if (mark) return mark;
    const at = this.created.get(id);
    if (at !== undefined) {
      if (at < this.repaired) return "lost";
      if (at < this.began) return "old";
    }
  }

  refused(id: string, mark: Mark): string | undefined {
    const current = this.state(id);
    if (current === "unavailable") return unavailable;
    if (current === "lost") return LOST;
    if (mark === "wallet" && current === "messages") return WALLET_OFF;
    if (mark === "messages" && (current === "wallet" || current === "old")) return WALLET_USED;
  }

  mark(id: string, mark: Mark): string | undefined {
    const reason = this.refused(id, mark);
    if (reason) return reason;
    return this.saveTree(id, mark);
  }

  // Existing children can still have a live request when their parent first shares.
  follow(parent: string, child: string) {
    let children = this.children.get(parent);
    if (!children) this.children.set(parent, children = new Set());
    children.add(child);
    const mark = this.state(parent);
    if (!mark || mark === "unavailable") return;
    if (mark === "old" && this.state(child) === "old") return;
    let choice: Entry = mark === "old" ? "wallet" : mark;
    if (!this.inherited.has(child) && this.marks.get(key(child)) === choice) return;
    const refusal = this.saveTree(child, choice);
    if (!refusal) return;
    if (refusal !== unavailable) {
      // A previously independent branch has conflicting history. Neither
      // direction is safe, even after the next restart.
      choice = "lost";
      if (!this.saveTree(child, choice)) return;
    }
    // A full disk must not leave a grandchild's approval live. Install
    // every restriction before invoking any abort listener. Retry on refresh.
    const branch = this.descendants(child);
    for (const id of branch) this.inherited.set(id, choice);
    if (choice !== "wallet") for (const id of branch) this.cards.get(id)?.abort();
  }

  private descendants(id: string) {
    const ids = new Set([id]);
    for (const current of ids) for (const child of this.children.get(current) ?? []) ids.add(child);
    return ids;
  }

  // Check every descendant before changing any. Flush the whole branch
  // to both files before abort listeners or the UI run.
  private saveTree(id: string, mark: Entry): string | undefined {
    const additions = new Map<string, string>();
    const version = this.version;
    for (const current of this.descendants(id)) {
      const prior = this.state(current);
      if (prior === "unavailable") return unavailable;
      if (prior === "old" && mark === "messages") return WALLET_USED;
      if (mark !== "lost" && prior && prior !== "old" && prior !== mark)
        return prior === "lost" ? LOST : mark === "wallet" ? WALLET_OFF : WALLET_USED;
      if (mark !== prior || this.inherited.has(current)) additions.set(current, key(current));
    }
    if (!additions.size) return;
    if (this.file) {
      const lines = [...additions.values()].map(hash => hash + " " + mark + "\n").join("");
      let unlock;
      try {
        unlock = takeLock(this.copy + ".lock");
        // A different writer may have changed both the decisions we checked
        // and the offset to which a short write can safely roll back.
        if (!unlock || this.copyVersion() !== version) return unavailable;
        let primary = false;
        try {
          appendFileSync(this.file, lines, { flush: true, mode: 0o600 });
          primary = true;
          appendFileSync(this.copy, lines, { flush: true, mode: 0o600 });
          if (this.saveRecords?.(additions.keys(), mark) === false) throw Error(unavailable);
          this.length += lines.length;
        } catch {
          // ENOSPC can leave a prefix. Never append the next choice to it.
          truncateSync(this.file, this.length);
          if (primary) truncateSync(this.copy, this.length);
          return unavailable;
        }
        this.version = this.copyVersion();
      } catch { this.ready = false; return unavailable; }
      finally { unlock?.(); }
    }
    for (const [current, hash] of additions) {
      this.inherited.delete(current);
      this.marks.set(hash, mark);
    }
    if (mark !== "wallet") {
      for (const child of additions.keys()) {
        this.cards.get(child)?.abort();
        this.cards.delete(child);
      }
      this.changed?.();
    }
  }

  inherit(source: string | undefined, target: string) {
    if (source === undefined || source === target) return;
    const mark = this.state(source);
    if (!mark) return;
    if (mark === "unavailable" || this.state(target) === "unavailable") throw new Error(unavailable);
    // An old chat has exactly the rights of one that has used Market.
    if (mark === "old" && this.state(target) === "old") return;
    const reason = this.saveTree(target, mark === "old" ? "wallet" : mark);
    if (reason) throw new Error(reason);
  }

  card(id: string): AbortSignal {
    if (this.refused(id, "wallet")) return AbortSignal.abort();
    let card = this.cards.get(id);
    if (!card) this.cards.set(id, card = new AbortController());
    return card.signal;
  }
}

// Standalone tests have no Electron profile. Desktop opens the file under
// the instance lock, before registering IPC or accepting a chat.
export let chatWallet = new ChatWallet();
export function openChatWallet(userData: string, coreHome = process.env.AGENC_HOME?.trim() || join(userData, "core")) {
  chatWallet = new ChatWallet(join(userData, "chat-wallet.log"), join(coreHome, "chat-wallet.log.copy"));
}

// Check at both Core's question and the private server's dispatch. A
// saved approval can skip the question entirely.
export function coreRefusal(id: string, tool: string, action?: unknown) {
  const state = chatWallet.state(id);
  if (state === "unavailable") return unavailable;
  if (state === "lost") return LOST;
  if (state !== "messages" || conversationTool(tool, action)) return;
  if (tool.startsWith("market_")) return WALLET_OFF;
  if (tool.startsWith("desktop_routine_")) return NO_AUTOMATION;
  return NO_COMMANDS;
}

export function requireOrdinaryChat(id: string | undefined) {
  if (id === undefined) return;
  const refusal = chatWallet.refused(id, "wallet");
  if (refusal) throw new Error(refusal === WALLET_OFF ? NO_AUTOMATION : refusal);
}
