/**
 * Shared answers for Core's read-only CLI inventories.
 *
 * Every read here starts a Core process (a cold Node start that also reads the
 * home's config, credentials and plugin folders). At launch the bridge's own
 * hydration, the renderer's settings prefetch and the window's first render
 * each asked for the same inventories, so a launch started about 30 of them in
 * its first seven seconds, eleven at once, while the daemon was still starting
 * beside them.
 *
 * A read that is already running is shared, and a finished answer is reused for
 * a few seconds. Anything this app changes through Core drops the kept answers
 * it can move, so the next read asks Core again: a config write drops config
 * and provider answers; a key, a sign-in, a plugin, skill or MCP change drops
 * them all. A failed read is never kept.
 */
export interface CliReadCacheOptions {
  /** How long a finished answer is reused. */
  readonly ttlMs: number;
  readonly now?: () => number;
}

interface Entry {
  readonly generation: number;
  readonly value: Promise<unknown>;
  settledAt: number | null;
}

export class CliReadCache {
  readonly #ttlMs: number;
  readonly #now: () => number;
  readonly #entries = new Map<string, Entry>();
  #generation = 0;

  constructor(options: CliReadCacheOptions) {
    this.#ttlMs = options.ttlMs;
    this.#now = options.now ?? Date.now;
  }

  /** The answer for `key`: a running read, a fresh kept one, or a new read. */
  read<T>(key: string, load: () => Promise<T>): Promise<T> {
    const kept = this.#entries.get(key);
    if (kept !== undefined && kept.generation === this.#generation &&
      (kept.settledAt === null || this.#now() - kept.settledAt < this.#ttlMs)) {
      return kept.value as Promise<T>;
    }
    const generation = this.#generation;
    let value: Promise<T>;
    try {
      value = load();
    } catch (error) {
      return Promise.reject(error);
    }
    const entry: Entry = { generation, value, settledAt: null };
    this.#entries.set(key, entry);
    value.then(
      () => { entry.settledAt = this.#now(); },
      () => { if (this.#entries.get(key) === entry) this.#entries.delete(key); },
    );
    return value;
  }

  /**
   * Something this app did may change these answers: ask Core again next time.
   * Without prefixes every kept answer goes. A read still running keeps its
   * answer for whoever asked, and is not kept for later.
   */
  invalidate(prefixes?: readonly string[]): void {
    if (prefixes === undefined) {
      this.#generation += 1;
      this.#entries.clear();
      return;
    }
    for (const key of [...this.#entries.keys()]) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) this.#entries.delete(key);
    }
  }
}
