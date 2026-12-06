import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/**
 * A new chat's Core session made before the person sends its first message, as
 * the TUI makes its session at start-up: agent.create and the Desktop tools
 * attachment run while the person types, not after Enter.
 *
 * One at a time. It is handed out only to a send whose settings give the same
 * key on the same daemon connection, and only once. Any other outcome retires
 * it with Core's unused-prewarm stop, which also archives its untouched thread,
 * so a session nobody used leaves nothing to list, resume or continue. Core
 * still lists a stopped session until its daemon restarts, so a retired one
 * stays out of the lists for as long as this slot lives, and, through the
 * slot's memory, in the next app run too: a daemon started on its own (the
 * TUI, `agenc daemon start`) outlives the app and keeps listing it.
 */
export const UNUSED_PREWARM_STOP_REASON = "tui_prewarm_unused";

/** The settings that decide what agent.create makes, hashed: the environment holds provider keys. */
export function preparedSessionKey(parts: Readonly<Record<string, unknown>>): string {
  const ordered = Object.fromEntries(Object.entries(parts).sort(([a], [b]) => a.localeCompare(b)));
  return createHash("sha256").update(JSON.stringify(ordered)).digest("hex");
}

export interface PreparedSessionValue {
  readonly agentId: string;
}

interface Entry<T> {
  readonly key: string;
  readonly generation: number;
  readonly ready: Promise<T | null>;
  ids: ReadonlySet<string>;
  /** Retired while Core was still making it: the ids Core names it by are hidden for good at once. */
  retired?: boolean;
}

/**
 * What an app run keeps of the ids it retired, for the next run: with the daemon instance that listed them. A daemon
 * that restarted lists none of them, so another instance's ids are dropped.
 */
export interface RetiredSessions {
  readonly instanceId: string | null;
  readonly ids: readonly string[];
}

export interface RetiredSessionMemory {
  readonly load: () => RetiredSessions;
  /** Merges with what another app instance saved for the same daemon instance. */
  readonly save: (retired: RetiredSessions) => void;
}

/** A safety bound on the file only; an app run never forgets an id it retired. */
export const RETIRED_SESSION_IDS_SAVED = 2_000;

function readRetired(path: string): RetiredSessions {
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as { instanceId?: unknown; ids?: unknown };
    const ids = Array.isArray(data.ids)
      ? data.ids.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 200).slice(-RETIRED_SESSION_IDS_SAVED)
      : [];
    return { instanceId: typeof data.instanceId === "string" && data.instanceId.length > 0 ? data.instanceId : null, ids };
  } catch {
    return { instanceId: null, ids: [] };
  }
}

/**
 * The retired ids in a file of the app's own data (0600): ids and the daemon instance only. A missing or damaged file
 * holds none; a failed write leaves the ids to this run only.
 */
export function retiredSessionFile(path: string, log?: (line: string) => void): RetiredSessionMemory {
  return {
    load: () => readRetired(path),
    save: (retired) => {
      const temp = `${path}.${process.pid}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
        const saved = readRetired(path);
        const ids = saved.instanceId === retired.instanceId && retired.instanceId !== null
          ? [...new Set([...saved.ids, ...retired.ids])] : [...retired.ids];
        writeFileSync(temp, JSON.stringify({ schemaVersion: 2, instanceId: retired.instanceId, ids: ids.slice(-RETIRED_SESSION_IDS_SAVED) }), { mode: 0o600 });
        chmodSync(temp, 0o600);
        renameSync(temp, path);
      } catch (error) {
        log?.(`prepared session: could not keep the retired ids for the next run: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        try { rmSync(temp, { force: true }); } catch { /* left for the next save */ }
      }
    },
  };
}

export class PreparedSessionSlot<T extends PreparedSessionValue> {
  #current: Entry<T> | null = null;
  /** Ids of sessions this run retired, or is retiring: never a chat, also once their stop has finished. */
  readonly #retired = new Set<string>();
  readonly #retire: (value: T) => Promise<void>;
  readonly #memory: RetiredSessionMemory | undefined;
  /** Ids an earlier app run retired, and the daemon instance that listed them. */
  readonly #earlier = new Set<string>();
  #earlierInstance: string | null;
  /** The daemon instance this run is connected to; null until one answered. */
  #instanceId: string | null = null;

  constructor(retire: (value: T) => Promise<void>, memory?: RetiredSessionMemory) {
    this.#retire = retire;
    this.#memory = memory;
    const saved = memory?.load() ?? { instanceId: null, ids: [] };
    this.#earlierInstance = saved.instanceId;
    for (const id of saved.ids) this.#earlier.add(id);
  }

  /**
   * The daemon instance this app is connected to. An earlier run's ids for another instance are dropped: that daemon
   * restarted, so its stopped sessions are gone. This run's ids are kept: a stop owed to the old daemon goes to the
   * new one, which lists the session it restored until it restarts in turn.
   */
  daemonInstance(instanceId: string | undefined): void {
    if (instanceId === undefined || instanceId === this.#instanceId) return;
    this.#instanceId = instanceId;
    if (this.#earlierInstance !== null && this.#earlierInstance !== instanceId) this.#earlier.clear();
    this.#earlierInstance = instanceId;
    this.#save();
  }

  /** Ids of a session made ahead that was retired outside the slot (taken, then not used): hidden and kept too. */
  hideRetired(ids: Iterable<string>): void {
    const before = this.#retired.size;
    for (const id of ids) this.#retired.add(id);
    if (this.#retired.size !== before) this.#save();
  }

  #save(): void {
    this.#memory?.save({ instanceId: this.#instanceId ?? this.#earlierInstance, ids: [...this.#earlier, ...this.#retired] });
  }

  /** Whether a listing row belongs to a session made ahead and not handed out. */
  hides(id: unknown): boolean {
    return typeof id === "string" && ((this.#current !== null && this.#current.ids.has(id)) || this.#retired.has(id) || this.#earlier.has(id));
  }

  /** Whether a session with this key is already made or being made. */
  holds(key: string, generation: number): boolean {
    return this.#current !== null && this.#current.key === key && this.#current.generation === generation;
  }

  /**
   * Makes the next session ahead; one made with other settings is retired first.
   * `make` names the session's ids as soon as Core answered, so listings hide it
   * while the rest of its setup runs.
   */
  prepare(key: string, generation: number, make: (named: (ids: readonly string[]) => void) => Promise<T | null>): void {
    if (this.holds(key, generation)) return;
    void this.discard();
    const entry: Entry<T> = { key, generation, ready: Promise.resolve(null), ids: new Set() };
    const named = (ids: readonly string[]): void => {
      entry.ids = new Set(ids);
      if (entry.retired === true) this.hideRetired(ids);
    };
    (entry as { ready: Promise<T | null> }).ready = make(named).catch(() => null);
    this.#current = entry;
    void entry.ready.then((value) => { if (value === null && this.#current === entry) this.#current = null; });
  }

  /**
   * The session made ahead for exactly these settings, once; null when there is
   * none. A session made for other settings or another connection is retired.
   */
  async take(key: string, generation: number): Promise<T | null> {
    const current = this.#current;
    if (current === null) return null;
    if (current.key !== key || current.generation !== generation) { void this.discard(); return null; }
    this.#current = null;
    return current.ready;
  }

  /** Retires the session made ahead, if any. */
  async discard(): Promise<void> {
    const current = this.#current;
    if (current === null) return;
    this.#current = null;
    current.retired = true;
    // Saved before the stop: the app may quit before Core answers it.
    const hide = (): void => { this.hideRetired(current.ids); };
    hide();
    const value = await current.ready;
    hide();
    if (value !== null) await this.#retire(value).catch(() => undefined);
  }
}
