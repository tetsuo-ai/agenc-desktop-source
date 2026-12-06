import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bubblewrapCommand, confinementAvailable, outsideAgentEnv, seatbeltCommand } from "./confinement.js";
import { atLeast, parseVersion } from "./connect/agentRegistry.js";
import type { OutsideAgentLauncherDeps } from "./launcher.js";
import { antigravityWindows, hermesWindows } from "./chat/planLimits.js";
import { runPiped } from "./ownSession.js";
import type { PlanWindow } from "../../shared/chatUsage.js";

export type PlanCommandAgent = "antigravity" | "hermes";

/** `agy -p /usage` reads a Google plan's windows; off while Antigravity runs only on a Gemini API key. */
const AGY_USAGE_ASKED: boolean = false;

export function supportsAgyUsage(version: string | null): boolean {
  // Earlier releases may send /usage to the model.
  const have = parseVersion(version);
  return have !== null && atLeast(have, [1, 1, 11]);
}

type LauncherPaths = Pick<OutsideAgentLauncherDeps, "platform" | "detect" | "tmpRoot" | "home" |
  "walletSocketDir" | "userDataPath" | "extraDenied" | "baseEnv">;

/** Run only the CLI's account command, from a private empty working directory. */
export async function readCliPlanWindows(deps: LauncherPaths, harness: PlanCommandAgent): Promise<PlanWindow[]> {
  const platform = deps.platform ?? process.platform;
  const wall = confinementAvailable(platform);
  if (!wall.ok) return [];
  const cli = await deps.detect(harness);
  if (!cli.path || !cli.installed) return [];
  // Antigravity runs here only on a Gemini API key, which has no plan windows, and agy cannot say whether its sign-in
  // is a consumer plan, where Google does not support it in other apps (antigravityKey.ts): never ask it for /usage.
  if (harness === "antigravity" && !AGY_USAGE_ASKED) return [];
  if (harness === "antigravity" && !supportsAgyUsage(cli.version)) return [];
  const dir = await mkdtemp(join(deps.tmpRoot, "agenc-usage-"));
  try {
    const plan = { harness, home: deps.home, cwd: dir, configDir: dir, controlSocketDir: dir,
      walletSocketDir: deps.walletSocketDir, userDataPath: deps.userDataPath, uid: process.getuid?.() ?? 0,
      ...(deps.extraDenied ? { extraDenied: deps.extraDenied } : {}) };
    const args = harness === "hermes" ? ["usage", "--json"] : ["-p", "/usage", "--output-format", "json"];
    const command = { file: cli.path, args };
    const confined = platform === "darwin" ? seatbeltCommand(plan, command, join(dir, "agenc-outside-agent.sb"))
      : bubblewrapCommand(plan, command, { bwrap: wall.tool });
    for (const file of confined.files) await writeFile(join(dir, file.name), file.content, { mode: 0o600 });
    const run = await runPiped(confined.file, confined.args, {
      cwd: dir, env: outsideAgentEnv(deps.baseEnv(), harness), timeoutMs: 10_000, maxBuffer: 64 * 1024,
    });
    if (run.code !== 0 || run.timedOut || run.overflow) throw new Error("The agent's usage command did not answer.");
    const data: unknown = JSON.parse(run.stdout);
    return harness === "hermes" ? hermesWindows(data) : antigravityWindows(data);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
