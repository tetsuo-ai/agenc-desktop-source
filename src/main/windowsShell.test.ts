import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  WINDOWS_SHELL_DOWNLOAD,
  findWindowsShell,
  windowsShellPrerequisite,
} from "./windowsShell.js";

/**
 * Core will not start a session on Windows without Git Bash, and it says so
 * only once the agent is already starting. These check that the same answer is
 * available before then, and that it is never wrong about a machine that has
 * one.
 */

function executable(path: string): string {
  writeFileSync(path, "#!/bin/sh\n", { mode: 0o755 });
  chmodSync(path, 0o755);
  return path;
}

describe("the shell Core would use on Windows", () => {
  it("is the one AGENC_SHELL names", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-shell-"));
    const shell = executable(join(root, "bash.exe"));
    expect(findWindowsShell({ AGENC_SHELL: shell })).toBe(shell);
  });

  it("is nothing when AGENC_SHELL names something that is not there", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-shell-"));
    expect(findWindowsShell({ AGENC_SHELL: join(root, "absent.exe") })).toBeUndefined();
  });

  it("is found under a per-user Git for Windows install", () => {
    const localAppData = mkdtempSync(join(tmpdir(), "agenc-local-"));
    const bin = join(localAppData, "Programs", "Git", "bin");
    mkdirSync(bin, { recursive: true });
    const shell = executable(join(bin, "bash.exe"));
    expect(findWindowsShell({ LOCALAPPDATA: localAppData })).toBe(shell);
  });

  it("is never taken from PATH, which Core does not trust", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-path-"));
    executable(join(root, "bash.exe"));
    expect(findWindowsShell({ PATH: root })).toBeUndefined();
  });
});

describe("what a machine is told", () => {
  it("says what to install and where, when there is no shell", () => {
    const message = windowsShellPrerequisite("win32", {});
    expect(message).toContain("Git for Windows");
    expect(message).toContain(WINDOWS_SHELL_DOWNLOAD);
    expect(message).toContain("AGENC_SHELL");
  });

  it("says nothing when a shell is there", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-shell-"));
    const shell = executable(join(root, "bash.exe"));
    expect(windowsShellPrerequisite("win32", { AGENC_SHELL: shell })).toBeUndefined();
  });

  it("says nothing on a platform that ships one", () => {
    expect(windowsShellPrerequisite("darwin", {})).toBeUndefined();
    expect(windowsShellPrerequisite("linux", {})).toBeUndefined();
  });
});
