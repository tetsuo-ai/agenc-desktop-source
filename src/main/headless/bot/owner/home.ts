/**
 * The folder that holds the wallet, and how a wallet gets into it: whole or
 * not at all. A new or restored wallet is built in a folder beside its place,
 * opened again from the disk and only then moved. `config.json` comes last:
 * without it nothing else starts. A power cut at any point leaves what was
 * there before or the complete new wallet, and `recover` finishes the move.
 * A wallet that was in place goes aside. It is never deleted.
 */
import { randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { BotFailure, type BotConfig, type BotPaths } from "../contract.js";
import { prepareFolders, privateFolder } from "../paths.js";
import { makeKey } from "../store/key.js";
import { readWhole, syncFolder, writeWhole } from "../store/lines.js";

/** Everything that belongs to one wallet and leaves with it. The config goes first when a wallet leaves and last when one arrives. */
const LEAVING = ["config.json", "wallet", "secret", "state", "jobs"] as const;
const ARRIVING = ["secret", "wallet", "config.json"] as const;
const STAGED = /^new-[0-9a-f]{12}$/;
const READY = "ready.json";
const CONNECTION = "connection.json";
// writeWhole in create mode may publish a relative link to this private sibling.
// Both names belong to the bot, even while the connector is creating them.
const profileKey = (name: string): boolean => name === "messages.key" || /^\.messages\.key\.\d+\.[0-9a-f]{32}$/.test(name);

/** A file in `state` that says something about the wallet that arrives, such as that it came from a backup. */
export interface StateNote { readonly name: string; readonly text: string }
/** `aside`: where what was in the place goes, and where anything goes that turns up in the way later. */
interface Move {
  readonly aside: string;
  readonly cleared: boolean;
  readonly note?: StateNote;
  /** Names only. Older moves installed the entire directory in a single rename. */
  readonly secretNames?: readonly string[];
}

function stagedSecrets(folder: string): string[] {
  const names = readdirSync(privateFolder(folder)).sort();
  if (names.some(profileKey)) throw new BotFailure("failed", import.meta.agencMarketOnly ? "A wallet cannot replace a private test profile." : "A wallet cannot replace the Messages profile.");
  return names;
}

/** Flush all there is below `folder`. A wallet that is announced as saved is on the disk, not on its way there. */
function syncTree(folder: string): void {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) syncTree(path);
    else if (entry.isFile()) {
      const fd = openSync(path, "r");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    }
  }
  syncFolder(folder);
}

const inside = (folder: string): string[] => existsSync(folder) ? readdirSync(folder) : [];

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const asideName = (now: number): string => join("earlier", new Date(now).toISOString().replace(/[:.]/g, "-"));
const newName = (): string => `new-${randomBytes(6).toString("hex")}`;

export class Home {
  constructor(readonly paths: BotPaths) {}

  path(...parts: string[]): string {
    return join(this.paths.home, ...parts);
  }

  /** Make the folders, and refuse a home that others can look into. */
  prepare(): void {
    const made = !existsSync(this.paths.home);
    prepareFolders(this.paths);
    if (made) syncFolder(dirname(this.paths.home));
    syncFolder(this.paths.home);
  }

  /** The wallet that is set up here, or null. */
  config(): BotConfig | null {
    const value = readWhole<BotConfig>(this.paths.config);
    if (value === null) return null;
    if (value.v !== 1 || (value.network !== "mainnet" && value.network !== "sandbox") || !/^[0-9a-f]{64}$/.test(value.ownerSalt) ||
        typeof value.agentId !== "string" || value.agentId === "" || !ADDRESS.test(value.bot) || !ADDRESS.test(value.owner)) {
      throw new BotFailure("failed", "The settings of your wallet (config.json) are damaged. The wallet itself was not touched.");
    }
    return value;
  }

  /** Whether the owner saw this wallet confirmed. A setup that lost its window right before that is asked about again. */
  confirmed(): boolean {
    try {
      return readWhole(this.path("state", "owner.json")) !== null;
    } catch {
      return false;
    }
  }

  confirm(now: number): void {
    privateFolder(this.path("state"));
    writeWhole(this.path("state", "owner.json"), `${JSON.stringify({ v: 1, seenAt: now })}\n`);
  }

  /** The paths of a wallet that is still in the making, for the same wallet service. */
  within(staged: string): BotPaths {
    return {
      ...this.paths, wallet: join(staged, "wallet"), machineKey: join(staged, "secret", "machine.key"), ownerKey: join(staged, "secret", "owner.key"),
      connection: join(staged, "secret", CONNECTION), walletSocket: join(this.paths.run, "setup.sock"),
    };
  }

  /** A place to build a wallet in, with a new machine key. The owner's own Solana connection comes along. */
  stage(): string {
    const folder = this.path(newName());
    for (const path of [folder, join(folder, "secret"), join(folder, "wallet")]) privateFolder(path);
    const inside = this.within(folder);
    makeKey(inside.machineKey);
    const connection = readWhole<object>(this.paths.connection);
    if (connection !== null) writeWhole(inside.connection, `${JSON.stringify(connection)}\n`);
    return folder;
  }

  /**
   * A wallet that was never moved into place was never shown, so nobody sent
   * money to it. One whose move began stays: `recover` finishes it.
   */
  discard(staged: string): void {
    if (STAGED.test(basename(staged)) && dirname(staged) === this.paths.home && !existsSync(join(staged, READY))) {
      rmSync(staged, { recursive: true, force: true });
    }
  }

  /** Neither the bot's Messages profile nor the connection copied by `stage` is a wallet. */
  #occupied(): boolean {
    return existsSync(this.paths.config) || inside(this.paths.wallet).length > 0 ||
      inside(dirname(this.paths.machineKey)).some((name) => name !== CONNECTION && !profileKey(name));
  }

  /** Move a checked wallet into place. Whatever runs on the old one must have ended. */
  commit(staged: string, config: BotConfig, now: number, note?: StateNote): { readonly aside: string | null } {
    writeWhole(join(staged, "config.json"), `${JSON.stringify(config)}\n`);
    syncTree(staged);
    const occupied = this.#occupied();
    const aside = asideName(now);
    const secretNames = stagedSecrets(join(staged, "secret"));
    this.#mark(staged, { aside, cleared: !occupied, secretNames, ...(note && { note }) });
    this.#finish(staged);
    return { aside: occupied ? this.path(aside) : null };
  }

  /** A move that was cut off. What stands in the folder is then half of one wallet and half of another. */
  unfinished(): boolean {
    return inside(this.paths.home).some((name) => STAGED.test(name) && existsSync(this.path(name, READY)));
  }

  /** Clean up after a setup that was cut off. Says whether a move that had begun was finished. */
  recover(): "finished" | "nothing" {
    let outcome: "finished" | "nothing" = "nothing";
    for (const name of inside(this.paths.home)) {
      if (!STAGED.test(name)) continue;
      const staged = this.path(name);
      if (existsSync(join(staged, READY))) {
        this.#finish(staged);
        outcome = "finished";
      } else rmSync(staged, { recursive: true, force: true });
    }
    return outcome;
  }

  /** Put the wallet that is here aside, so that a new one can be made. Cut off, it is finished like a move into place. */
  setAside(now: number): string {
    const staged = this.path(newName());
    privateFolder(staged);
    const aside = asideName(now);
    this.#mark(staged, { aside, cleared: false });
    this.#finish(staged);
    return this.path(aside);
  }

  /** Nothing in the way is deleted. An empty folder is only a place: every start of a program makes them anew. */
  #makeWay(path: string, aside: string): void {
    if (!existsSync(path)) return;
    if (lstatSync(path).isDirectory() && readdirSync(path).length === 0) return rmdirSync(path);
    privateFolder(dirname(aside));
    privateFolder(aside);
    let target = join(aside, basename(path));
    for (let count = 2; existsSync(target); count += 1) target = join(aside, `${basename(path)}-${count}`);
    renameSync(path, target);
    for (const folder of [aside, dirname(aside), this.paths.home]) syncFolder(folder);
  }

  /** Keep secret/ in place. Messages can open or create its key independently of wallet setup. */
  #moveSecrets(aside: string, arriving?: { folder: string; names: readonly string[] }): void {
    const live = privateFolder(this.path("secret"));
    const here = readdirSync(live);
    const pending = arriving ? stagedSecrets(arriving.folder) : [];
    // On a retry, an expected name missing from staging has already arrived.
    // Anything else that turned up in the meantime still goes aside.
    const arrived = new Set(arriving?.names.filter(name => !pending.includes(name)));
    if (arriving) {
      if (pending.some(name => !arriving.names.includes(name)) || [...arrived].some(name => !here.includes(name)))
        throw new BotFailure("failed", "The files of the wallet being set up have changed.");
      if (pending.includes(CONNECTION)) arrived.add(CONNECTION); // Replace the copied setting directly.
    }
    const leaving = here.filter(name => !profileKey(name) && !arrived.has(name));
    if (leaving.length) {
      privateFolder(dirname(aside));
      privateFolder(aside);
      // Keep relative machine-key links with their targets, including on a second start.
      let target = privateFolder(join(aside, "secret"));
      for (let count = 2; leaving.some(name => lstatSync(join(target, name), { throwIfNoEntry: false })); count += 1)
        target = privateFolder(join(aside, `secret-${count}`));
      // Move the machine key last so a new one cannot appear midway through the archive.
      const machine = basename(this.paths.machineKey);
      for (const name of leaving) if (name !== machine) renameSync(join(live, name), join(target, name));
      if (leaving.includes(machine)) renameSync(join(live, machine), join(target, machine));
      for (const folder of [target, aside, dirname(aside), this.paths.home]) syncFolder(folder);
    }
    if (arriving) for (const name of pending) renameSync(join(arriving.folder, name), join(live, name));
    syncFolder(live);
    if (arriving) syncFolder(arriving.folder);
  }

  #mark(staged: string, move: Move): void {
    writeWhole(join(staged, READY), `${JSON.stringify(move)}\n`);
    syncFolder(this.paths.home);
  }

  /** Every step can be repeated, and each one leaves a state from which this goes on. */
  #finish(staged: string): void {
    const move = readWhole<Move>(join(staged, READY))!;
    const aside = this.path(move.aside);
    if (!move.cleared) {
      for (const name of LEAVING) {
        if (name === "secret") this.#moveSecrets(aside);
        else this.#makeWay(this.path(name), aside);
      }
      // From here on what stands in the folder is the new wallet.
      this.#mark(staged, { ...move, cleared: true });
    }
    if (move.note) {
      // It is there before the wallet is: no cut leaves the one without the other.
      privateFolder(this.path("state"));
      writeWhole(this.path("state", move.note.name), move.note.text);
    }
    for (const name of ARRIVING) {
      if (!existsSync(join(staged, name))) continue;
      if (name === "secret") {
        const folder = join(staged, name);
        const names = move.secretNames ?? stagedSecrets(folder);
        if (!move.secretNames) this.#mark(staged, { ...move, cleared: true, secretNames: names });
        this.#moveSecrets(aside, { folder, names });
        continue;
      }
      this.#makeWay(this.path(name), aside);
      renameSync(join(staged, name), this.path(name));
      syncFolder(this.paths.home);
    }
    rmSync(staged, { recursive: true, force: true });
    syncFolder(this.paths.home);
  }
}
