/**
 * Project trust, as Core decides it.
 *
 * Core keys trust by project root. A session resolves its folder to the
 * nearest ancestor holding a project-root marker (`.git`, `package.json`,
 * or the configured `project_root_markers`) and looks that root up exactly.
 * The app used to write and check the exact folder the user picked, so a
 * folder inside a repository stayed untrusted in Core, and every tool call
 * there asked for approval, while the app called it trusted. Core now answers
 * both questions (`project.trustStatus`, `project.trust`), so it stays the one
 * authority on which project a folder belongs to.
 *
 * A Core older than protocol 1.16 does not know those methods. Only then does
 * this fall back to the exact-folder list, which is what that Core reads.
 * Nothing here writes outside the daemon's own home (AGENC_HOME): the packaged
 * app runs its Core from a private home, and a record anywhere else is one no
 * daemon reads. That is also why the old `~/.agenc.json` record is gone.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { resolveAgencHome } from "../vendor/agenc-sdk/index.js";

export const TRUSTED_PROJECTS_FILENAME = "trusted-projects.json";

export function trustedProjectsFile(
  env: NodeJS.ProcessEnv = process.env,
  userHome?: string,
): string {
  return join(resolveAgencHome(env, userHome), TRUSTED_PROJECTS_FILENAME);
}

/** Trust for a folder, keyed by the project root that holds it. */
export interface ProjectTrustState {
  /** The folder, in the spelling Core compares. */
  readonly cwd: string;
  /** Where trust is recorded. Equal to `cwd` on the fallback path. */
  readonly projectRoot: string;
  readonly trusted: boolean;
}

export interface ProjectTrustRecord extends ProjectTrustState {
  /** False when this call is what trusted the project. */
  readonly alreadyTrusted: boolean;
}

/** The two Core calls, as DaemonBridge exposes them. */
export interface CoreProjectTrust {
  projectTrustStatus(cwd: string): Promise<unknown>;
  trustProject(cwd: string): Promise<unknown>;
}

/** Core answered without the method: it predates protocol 1.16. */
export function isUnsupportedDaemonMethod(error: unknown): boolean {
  if (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === -32601
  ) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /method not found|not implemented|unknown (daemon )?method/i.test(message);
}

export async function readProjectTrust(
  core: CoreProjectTrust,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProjectTrustState> {
  let answer: unknown;
  try {
    answer = await core.projectTrustStatus(cwd);
  } catch (error) {
    if (!isUnsupportedDaemonMethod(error)) throw error;
    const path = resolve(cwd);
    const entries = listEntries(await readTrustFile(trustedProjectsFile(env)));
    return {
      cwd: path,
      projectRoot: path,
      trusted: entries.some((entry) => resolve(entry.path) === path),
    };
  }
  const state = coreTrustState(answer);
  return { cwd: state.cwd, projectRoot: state.projectRoot, trusted: state.trusted };
}

export async function recordProjectTrust(
  core: CoreProjectTrust,
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ProjectTrustRecord> {
  let answer: unknown;
  try {
    answer = await core.trustProject(cwd);
  } catch (error) {
    if (!isUnsupportedDaemonMethod(error)) throw error;
    return recordExactFolder(cwd, env);
  }
  const state = coreTrustState(answer);
  if (!state.trusted) throw new Error("Core did not record trust for this folder");
  return {
    cwd: state.cwd,
    projectRoot: state.projectRoot,
    trusted: true,
    alreadyTrusted: state.alreadyTrusted === true,
  };
}

function coreTrustState(
  value: unknown,
): ProjectTrustState & { readonly alreadyTrusted?: unknown } {
  const answer = value as Partial<Record<string, unknown>> | null;
  if (
    typeof answer !== "object" ||
    answer === null ||
    typeof answer.cwd !== "string" ||
    typeof answer.projectRoot !== "string" ||
    typeof answer.trusted !== "boolean"
  ) {
    throw new Error("Core sent an unreadable project trust answer");
  }
  return {
    cwd: answer.cwd,
    projectRoot: answer.projectRoot,
    trusted: answer.trusted,
    alreadyTrusted: answer.alreadyTrusted,
  };
}

interface TrustedProjectEntry {
  readonly path: string;
  readonly trustedAt: string;
}

async function readTrustFile(path: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function listEntries(file: Record<string, unknown>): TrustedProjectEntry[] {
  const list = file.trustedProjects;
  return Array.isArray(list)
    ? list.filter(
        (entry): entry is TrustedProjectEntry =>
          entry !== null &&
          typeof entry === "object" &&
          typeof (entry as TrustedProjectEntry).path === "string",
      )
    : [];
}

/**
 * What a pre-1.16 Core reads: exact folders in <AGENC_HOME>/trusted-projects.json.
 * The other records in that file (MCP server choices, acknowledgements) are
 * kept as they are.
 */
async function recordExactFolder(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<ProjectTrustRecord> {
  const path = resolve(cwd);
  const target = trustedProjectsFile(env);
  const file = await readTrustFile(target);
  const entries = listEntries(file);
  const alreadyTrusted = entries.some((entry) => resolve(entry.path) === path);
  if (!alreadyTrusted) {
    const trustedProjects = [
      ...entries,
      { path, trustedAt: new Date().toISOString() },
    ].sort((a, b) => a.path.localeCompare(b.path));
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(
      target,
      `${JSON.stringify({ ...file, version: 1, trustedProjects }, null, 2)}\n`,
      { mode: 0o600 },
    );
  }
  return { cwd: path, projectRoot: path, trusted: true, alreadyTrusted };
}
