/**
 * How the app runs git for the commits it makes for a Goal: the first commit
 * of a folder that was not a repository (goalInitRepo.ts) and the Apply's
 * merge (goalApply.ts). Both are the person's when their git settings name
 * them and AgenC's otherwise, and neither takes anything from the caller's
 * GIT_* variables.
 */

export type RunCommand = (
  file: string,
  args: readonly string[],
  options: { readonly env: NodeJS.ProcessEnv },
) => Promise<{ readonly stdout: string }>;

/**
 * The environment git runs with: none of the caller's GIT_* variables, which
 * could point it at another repository (GIT_DIR, GIT_WORK_TREE,
 * GIT_INDEX_FILE), add settings (GIT_CONFIG_*), or put a name on a commit
 * (GIT_AUTHOR_*, GIT_COMMITTER_*). The git panel and checkpoints drop them
 * too. GIT_CONFIG_NOSYSTEM stays, for tests.
 */
export function gitEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(base)) {
    if (!key.startsWith("GIT_") || key === "GIT_CONFIG_NOSYSTEM") env[key] = value;
  }
  return env;
}

/** git in one folder, with that environment. */
export function gitIn(
  dir: string,
  run: RunCommand,
  baseEnv: NodeJS.ProcessEnv = process.env,
): (args: readonly string[]) => Promise<{ readonly stdout: string }> {
  const env = gitEnvironment(baseEnv);
  return (args) => run("git", ["-C", dir, ...args], { env });
}

/**
 * Only the identity the person's git settings give. Without it git makes one
 * up from the login and the host name: whether it can depends on what the host
 * name resolves to, and the result would put the machine's network name into
 * a history the person may publish.
 */
export const CONFIGURED_IDENTITY_ONLY: readonly string[] = ["-c", "user.useConfigOnly=true"];

/** Who signs a Goal's commit when the person's git settings name no one. */
export const AGENC_IDENTITY: readonly string[] = ["-c", "user.name=AgenC", "-c", "user.email=agenc@localhost"];
