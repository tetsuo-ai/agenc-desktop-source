import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import type { HarnessId } from "./harnesses.js";

/**
 * 0.1.18: under the Bypass wall (writes "project"), Claude Code could read its sign-in from the login Keychain but not save
 * a renewed one ("Failed to refresh OAuth token: can't save to the Keychain"). An agent whose sign-in lives in the keychain
 * now saves there; every other agent still gets no keychain at all.
 * macOS only, and never the person's keychain: a throwaway keychain inside a throwaway home, written the way the agent
 * writes it (/usr/bin/security add-generic-password -U). Every keychain command runs with the throwaway home, so the user's
 * keychain search list is never changed; it is only read, to show that it stays as it was.
 */
describe.skipIf(process.platform !== "darwin")("the Bypass wall and an agent's own keychain", () => {
  it("lets Claude Code, Codex and Antigravity CLI save a renewed sign-in, and still refuses every other agent", () => {
    // Not under the temporary folders: the wall lets every agent write there, which would hide the keychain rule.
    const base = join(homedir(), ".agenc-kc-wall-tests");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const root = realpathSync(mkdtempSync(join(base, "run-")));
    const home = join(root, "home");
    const project = join(root, "project");
    const keychain = join(home, "Library", "Keychains", "probe.keychain-db");
    for (const dir of [project, join(home, "Library", "Keychains")]) mkdirSync(dir, { recursive: true });
    // With the throwaway home, create-keychain adds the new keychain to the throwaway home's search list, not the user's.
    const own = (args: string[]) => spawnSync("/usr/bin/security", args, { encoding: "utf8", env: { HOME: home, PATH: "/usr/bin:/bin" } });
    const userSearchList = () => spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
    const searchList = userSearchList();
    expect(own(["create-keychain", "-p", "probe", keychain]).status).toBe(0);
    try {
      expect(userSearchList()).toBe(searchList);
      const script = `/usr/bin/security add-generic-password -U -a PROBE -s agenc.wall.probe -w renewed-not-a-secret "${keychain}"` +
        ` >/dev/null 2>&1 && echo saved || echo refused`;
      const outcome = (harness: HarnessId): string => {
        const plan: ConfinementPlan = { harness, home, cwd: project, userDataPath: join(root, "userdata"),
          controlSocketDir: join(root, "control"), walletSocketDir: join(root, "wallet"), configDir: root, writes: "project",
          uid: process.getuid!() };
        const profile = join(root, `${harness}.sb`);
        const confined = seatbeltCommand(plan, { file: "/bin/sh", args: ["-c", script] }, profile);
        writeFileSync(profile, confined.files[0]!.content, { mode: 0o600 });
        const run = spawnSync(confined.file, confined.args, { encoding: "utf8", cwd: project, timeout: 60_000,
          env: { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: tmpdir() } });
        return run.stdout.trim();
      };
      for (const harness of ["claude-code", "codex", "antigravity"] as HarnessId[]) expect(outcome(harness), harness).toBe("saved");
      for (const harness of ["grok", "opencode", "pi"] as HarnessId[]) expect(outcome(harness), harness).toBe("refused");
      expect(own(["find-generic-password", "-a", "PROBE", "-s", "agenc.wall.probe", "-w", keychain]).stdout.trim()).toBe("renewed-not-a-secret");
    } finally {
      own(["delete-keychain", keychain]);
      // Only this run's folder: another run may be using the shared one.
      rmSync(root, { recursive: true, force: true });
    }
    expect(userSearchList()).toBe(searchList);
  }, 180_000);
});
