import { isAbsolute } from "node:path";
import type { ComposerProject, ComposerSkill } from "../shared/composerCatalog.js";

/** Core's own inventory, including project and plugin skills, with no local scan. */
export function parseComposerSkills(value: unknown): readonly ComposerSkill[] {
  if (!value || typeof value !== "object" || !("skills" in value) || !Array.isArray(value.skills)) {
    throw new Error("Core did not return a skill inventory.");
  }
  const seen = new Set<string>();
  return value.skills.flatMap((row: unknown) => {
    if (!row || typeof row !== "object" || !("name" in row) || typeof row.name !== "string" ||
        !/^[a-z0-9][a-z0-9:._-]*$/iu.test(row.name) ||
        ("userInvocable" in row && row.userInvocable === false) || seen.has(row.name)) return [];
    seen.add(row.name);
    return [{ name: row.name, ...("origin" in row && typeof row.origin === "string" ? { origin: row.origin } : {}),
      description: "description" in row && typeof row.description === "string"
      ? row.description.slice(0, 500) : "Use this skill" }];
  }).slice(0, 5000);
}

export function composerProjectCwd(request: ComposerProject, sessions: readonly { sessionId: string; cwd?: string }[]): string {
  if (!request || typeof request.cwd !== "string" || !isAbsolute(request.cwd)) throw new Error("Choose a project first.");
  if (request.sessionId !== undefined) {
    const session = sessions.find(row => row.sessionId === request.sessionId);
    if (!session?.cwd || session.cwd !== request.cwd) throw new Error("The chat project has changed. Open it again.");
    return session.cwd;
  }
  return request.cwd;
}


const inventories = new Map<string, { at: number; result: Promise<readonly ComposerSkill[]> }>();
export function loadComposerSkills(cwd: string, run: (cwd: string) => Promise<string>): Promise<readonly ComposerSkill[]> {
  const current = inventories.get(cwd);
  if (current && Date.now() - current.at < 30_000) return current.result;
  if (inventories.size >= 4) inventories.delete(inventories.keys().next().value!);
  const result = run(cwd).then(output => parseComposerSkills(JSON.parse(output)));
  inventories.set(cwd, { at: Date.now(), result });
  void result.catch(() => { if (inventories.get(cwd)?.result === result) inventories.delete(cwd); });
  return result;
}
