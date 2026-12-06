import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { ComposerFileResults } from "../shared/composerCatalog.js";

const MAX_FILES = 20_000;
const MAX_BYTES = 2 * 1024 * 1024;
const DEADLINE_MS = 800;
const SKIP = ["node_modules", ".git", ".agenc", ".ssh", ".codex", ".claude", ".env", ".venv", "venv", "vendor", "dist", "build", "out", "coverage", ".next", "target"];
const cache = new Map<string, { at: number; files: Promise<ComposerFileResults> }>();

function list(cwd: string, gitDir?: string): Promise<ComposerFileResults | null> {
  return new Promise((resolve) => {
    const args = ["-c", "core.fsmonitor=false", ...(gitDir ? [`--git-dir=${gitDir}`, `--work-tree=${cwd}`] : []), "-C", cwd,
      "ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", ".",
      ":(exclude)**/.env.*", ":(exclude).env.*", ...SKIP.flatMap(name => [`:(exclude)${name}/**`, `:(exclude)**/${name}/**`, `:(exclude)${name}`, `:(exclude)**/${name}`])];
    const child = spawn("git", args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    const paths = new Set<string>();
    let pending = "", bytes = 0, limited = false;
    const stop = (): void => { limited = true; child.kill(); };
    const timer = setTimeout(stop, DEADLINE_MS);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      bytes += Buffer.byteLength(chunk);
      if (bytes > MAX_BYTES) { stop(); return; }
      pending += chunk;
      const rows = pending.split("\0");
      pending = rows.pop() ?? "";
      for (const path of rows) {
        if (paths.size >= MAX_FILES) { stop(); break; }
        // Reject names that cannot be represented as a single safe reference.
        if (!path || isAbsolute(path) || path.split("/").includes("..") || /[\x00-\x1f\x7f]/u.test(path)) continue;
        paths.add(path);
      }
    });
    child.on("error", () => { clearTimeout(timer); resolve(null); });
    child.on("close", code => {
      clearTimeout(timer);
      resolve(code === 0 || limited ? { paths: [...paths], limited } : null);
    });
  });
}

async function indexProject(cwd: string): Promise<ComposerFileResults> {
  const tracked = await list(cwd);
  if (tracked !== null) return tracked;
  // Git can also apply nested .gitignore files to a plain folder. Keep its
  // empty index in a private temporary directory, never in the user's project.
  const gitDir = await mkdtemp(join(tmpdir(), "agenc-composer-index-"));
  try {
    await mkdir(join(gitDir, "objects"));
    await mkdir(join(gitDir, "refs"));
    await writeFile(join(gitDir, "HEAD"), "ref: refs/heads/composer\n");
    const result = await list(cwd, gitDir);
    if (result === null) throw new Error("Project files could not be listed.");
    return result;
  } finally {
    await rm(gitDir, { recursive: true, force: true });
  }
}

/** Lower scores rank first. Consecutive and basename matches beat scattered letters. */
export function composerFileScore(path: string, query: string): number | null {
  const text = path.toLowerCase(), needle = query.toLowerCase();
  if (!needle) return path.length;
  const base = text.slice(text.lastIndexOf("/") + 1);
  if (base === needle) return -1000;
  if (base.startsWith(needle)) return -500 + path.length / 1000;
  const substring = text.indexOf(needle);
  if (substring >= 0) return -100 + substring + path.length / 1000;
  let cursor = 0, gaps = 0;
  for (const char of needle) {
    const found = text.indexOf(char, cursor);
    if (found < 0) return null;
    gaps += found - cursor;
    cursor = found + 1;
  }
  return gaps + path.length / 1000;
}

export async function searchComposerFiles(cwd: string, query: string): Promise<ComposerFileResults> {
  if (!isAbsolute(cwd) || query.length > 256) throw new Error("Choose a project to search its files.");
  let entry = cache.get(cwd);
  if (!entry || Date.now() - entry.at > 5000) {
    if (cache.size >= 4) cache.delete(cache.keys().next().value!);
    entry = { at: Date.now(), files: indexProject(cwd) };
    cache.set(cwd, entry);
    void entry.files.catch(() => { if (cache.get(cwd) === entry) cache.delete(cwd); });
  }
  const indexed = await entry.files;
  const matches = indexed.paths.map(path => ({ path, score: composerFileScore(path, query) }))
    .filter((row): row is { path: string; score: number } => row.score !== null)
    .sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));
  return { paths: matches.slice(0, 30).map(row => row.path), limited: indexed.limited || matches.length > 30 };
}
