import { describe, expect, it } from "vitest";
import { captureLaunchSnapshot, LAUNCH_SNAPSHOT, rejectsDebugLaunch } from "../src/main/launchSnapshot.js";

describe("launch snapshot", () => {
  it("keeps the command line, environment and folder as they were at startup", () => {
    const env: NodeJS.ProcessEnv = { AGENC_HOME: "/tmp/lab home", PATH: "/usr/bin", UNSET: undefined };
    const argv = ["/Applications/AgenC.app/Contents/MacOS/AgenC", "--user-data-dir=/tmp/profile", "--use-mock-keychain"];
    const snapshot = captureLaunchSnapshot(argv, env, () => "/Users/me/work");
    // Later changes to the live process do not reach it.
    env.AGENC_HOME = "/somewhere/else";
    env.DNT_ELECTRON_DISABLE_SECURITY_WARNINGS = "1";
    argv.push("--added-later");
    expect(snapshot).toEqual({ argv: argv.slice(0, 3), env: { AGENC_HOME: "/tmp/lab home", PATH: "/usr/bin" }, cwd: "/Users/me/work" });
    expect(Object.isFrozen(snapshot.env)).toBe(true);
    expect(Object.isFrozen(snapshot.argv)).toBe(true);
  });

  it("leaves out what Electron adds to every main process itself", () => {
    const snapshot = captureLaunchSnapshot(["/Applications/AgenC.app/Contents/MacOS/AgenC"],
      { HOME: "/Users/me", ORIGINAL_XDG_CURRENT_DESKTOP: "undefined" }, () => "/");
    expect(snapshot.env).toEqual({ HOME: "/Users/me" });
  });

  it("refuses packaged startup with a debug switch in argv or Chromium", () => {
    for (const arg of ["--remote-debugging-port=0", "-remote-debugging-address=x", "/remote-debugging-pipe"]) {
      expect(rejectsDebugLaunch(true, [arg], () => false)).toBe(true);
      expect(rejectsDebugLaunch(false, [arg], () => false)).toBe(false);
    }
    expect(rejectsDebugLaunch(true, [], name => name === "remote-debugging-port")).toBe(true);
    expect(rejectsDebugLaunch(true, ["--profile=x"], () => false)).toBe(false);
  });

  it("strips debugging switches and separate values before a relaunch", () => {
    const snapshot = captureLaunchSnapshot(["app", "--profile=x", "--remote-debugging-port", "0",
      "-remote-debugging-address=localhost", "/remote-debugging-pipe", "--other"]);
    expect(snapshot.argv).toEqual(["app", "--profile=x", "--other"]);
  });

  it("falls back to the root when the launch folder is gone", () => {
    expect(captureLaunchSnapshot([], {}, () => { throw new Error("ENOENT: uv_cwd"); }).cwd).toBe("/");
    expect(LAUNCH_SNAPSHOT.argv[0]).toBe(process.argv[0]);
  });
});
