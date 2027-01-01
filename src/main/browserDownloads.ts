/**
 * Where a user tab's downloads and the pane's pictures are saved: `.agenc/downloads` in the open chat's project, or a
 * private folder of this run while no chat has one. The page names the file and the project may bring the folder, so
 * nothing on the way is followed when it is a link: what is saved here stays here.
 */
import { existsSync, lstatSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

// A Mac volume can treat differently cased or composed spellings as one file.
function reservation(path: string, platform: NodeJS.Platform) {
  if (platform === "win32") return path.toLowerCase();
  return platform === "darwin" ? path.normalize("NFD").toLowerCase() : path;
}

export class BrowserDownloads {
  constructor(private readonly system?: NodeJS.Platform) {}
  private get platform() { return this.system ?? process.platform; }
  #project: string | null = null;
  #own: string | null = null;
  /** Names given to downloads that are still running: their files may not be there yet. */
  readonly #running = new Set<string>();

  /** The open chat's project, or null. */
  get project(): string | null { return this.#project; }

  use(cwd: string): void {
    if (this.platform === "win32" ? /^(?:\\\\\?\\)?[a-z]:[\\/]/i.test(cwd) : cwd.startsWith("/")) this.#project = cwd;
  }

  /** The folder, made when it is missing. */
  folder(): string {
    if (this.#project === null) {
      if (this.#own === null || !existsSync(this.#own)) this.#own = mkdtempSync(join(tmpdir(), "agenc-browser-downloads-"));
      return this.#own;
    }
    let at = this.#project;
    for (const name of [".agenc", "downloads"]) {
      at = join(at, name);
      mkdirSync(at, { recursive: true });
      if (isLink(at)) throw new Error("This project's .agenc/downloads is a link to another folder, so nothing is saved there.");
    }
    return at;
  }

  /**
   * Where a file with this name goes, or null when it cannot be saved. A page can start a download by itself, so a file
   * that is there already is never replaced: the new one gets a number. `done` follows when the download has ended.
   */
  pathFor(name: string): string | null {
    try {
      const folder = this.folder(), file = basename(name);
      if (this.platform === "win32" && (/[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(file) ||
          /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(file))) return null;
      const [, stem, end = ""] = /^(.+?)((?:\.tar)?\.[^.]+)?$/s.exec(file)!;
      for (let number = 0; number < 1000; number++) {
        const target = join(folder, number === 0 ? file : `${stem} (${number})${end}`);
        // Chromium writes the second one first and gives it the name at the end.
        const early = `${target}.crdownload`;
        if (isLink(target) || isLink(early)) return null;
        if (this.#running.has(reservation(target, this.platform)) || this.#running.has(reservation(early, this.platform)) ||
            existsSync(target) || existsSync(early)) continue;
        this.#running.add(reservation(target, this.platform));
        this.#running.add(reservation(early, this.platform));
        return target;
      }
    } catch { /* The folder cannot be used. */ }
    return null;
  }

  done(target: string): void {
    this.#running.delete(reservation(target, this.platform));
    this.#running.delete(reservation(`${target}.crdownload`, this.platform));
  }
}
