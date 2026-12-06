import { mkdtemp, mkdir, rm , realpath} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { getPath: () => tmpdir(), getVersion: () => "fixture", isPackaged: false }, shell: {} }));
vi.mock("../src/main/keystore.js", () => ({ decryptProviderKeys: () => ({}), listProviderKeys: () => [] }));
import { runCommand } from "../src/main/daemon/cli.js";

it("runs composer inventory in the chosen project while retaining the old CLI default", async () => {
  // macOS hands out /var/folders/... for temp folders, which is /private/var/... once resolved.
  const root = await realpath(await mkdtemp(join(tmpdir(), "composer-cli-cwd-")));
  try {
    const project = join(root, "project");
    await mkdir(project);
    const args = ["-e", "process.stdout.write(process.cwd())"];
    const env = { AGENC_WORKSPACE: root };
    for (const fileBackedOutput of [false, true]) {
      expect(await runCommand(process.execPath, args, env, undefined, { fileBackedOutput, timeoutMs: 1000, cwd: project })).toBe(project);
      expect(await runCommand(process.execPath, args, env, undefined, { fileBackedOutput, timeoutMs: 1000 })).toBe(root);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
