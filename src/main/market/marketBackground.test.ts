/**
 * What the person's service manager is asked to run while an agent earns
 * with the app closed: only paths and a few plain settings, never a secret,
 * under a name of this profile's own.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { marketBackgroundAllowed, marketBackgroundManager } from "./marketBoot.js";
import {
  backgroundCommandState,
  backgroundName,
  launchdManager,
  launchdPlist,
  parseSystemdExecCommand,
  personServiceManager,
  plainSettings,
  runCommand,
  ServiceStatusUnknown,
  systemdRunArgs,
  systemdUserManager,
  unlockSocketFromCommand,
  unlockSocketPath,
  type BackgroundSpec,
  type CommandResult,
} from "./marketBackground.js";

const SPEC: BackgroundSpec = {
  name: "ai.tetsuo.agenc-market.0123456789abcdef",
  command: ["/opt/node/bin/node", "/app/service.mjs", "serve", "--network", "mainnet", "--unlock-socket", "/tmp/w/x.open"],
  env: { PATH: "/usr/bin:/bin", HOME: "/home/person", AGENC_HOME: "/home/person/.agenc" },
  folder: "/home/person/.config/AgenC/wallet/background",
};

/** A service manager that records what it was asked and answers as told. */
function fakeRunner(answers: (command: string, args: readonly string[]) => number | null | CommandResult) {
  const calls: Array<{ command: string; args: readonly string[] }> = [];
  const run = async (command: string, args: readonly string[]): Promise<CommandResult> => {
    calls.push({ command, args });
    const result = answers(command, args);
    return typeof result === "object" && result !== null ? result : { status: result, stdout: "", stderr: "" };
  };
  return { run, calls };
}

describe("the background service's name and sockets", () => {
  it("are this profile's and this network's own", () => {
    const a = backgroundName("/home/person/.config/AgenC", "mainnet");
    expect(a).toMatch(/^ai\.tetsuo\.agenc-market\.[0-9a-f]{16}$/);
    expect(backgroundName("/home/person/.config/AgenC", "sandbox")).not.toBe(a);
    expect(backgroundName("/tmp/test-profile", "mainnet")).not.toBe(a);
    expect(unlockSocketPath("/tmp/agenc-desktop-wallet-1000/abc.sock")).toBe("/tmp/agenc-desktop-wallet-1000/abc.open");
  });

  it("carries only plain settings, so no key or token can ride along", () => {
    expect(
      plainSettings({
        PATH: "/usr/bin",
        HOME: "/home/person",
        AGENC_HOME: "/home/person/.agenc",
        OPENAI_API_KEY: "sk-secret",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        AGENC_MARKET_RPC_URL: "https://rpc.example/?api-key=secret",
        AGENC_WALLET_UNLOCK: "c2VjcmV0",
        LANG: "en_US.UTF-8\nInjected=1",
      }),
    ).toEqual({ PATH: "/usr/bin", HOME: "/home/person", AGENC_HOME: "/home/person/.agenc" });
  });
});

describe("asking the service manager", () => {
  it("never holds up the app while a system tool answers", async () => {
    let ticked = false;
    const timer = setTimeout(() => {
      ticked = true;
    }, 20);
    const result = await runCommand(process.execPath, ["-e", "setTimeout(() => process.stdout.write('done'), 400)"]);
    clearTimeout(timer);
    expect(result).toEqual({ status: 0, stdout: "done", stderr: "" });
    // The app's own work went on meanwhile.
    expect(ticked).toBe(true);
  });

  it("gives no status for a tool that is not there, and the tool's own for a failure", async () => {
    expect((await runCommand("/nonexistent/systemctl", [])).status).toBeNull();
    expect((await runCommand(process.execPath, ["-e", "process.exit(3)"])).status).toBe(3);
  });
});

describe("on Linux", () => {
  it("asks systemd for a transient user service that stops cleanly and comes back after a crash", () => {
    const args = systemdRunArgs(SPEC);
    expect(args.slice(0, 2)).toEqual(["--user", `--unit=${SPEC.name}`]);
    expect(args).toEqual(
      expect.arrayContaining([
        "--collect",
        "--property=Restart=on-failure",
        "--property=KillSignal=SIGTERM",
        "--property=UMask=0077",
        "--setenv=AGENC_HOME=/home/person/.agenc",
      ]),
    );
    expect(args.slice(args.indexOf("--") + 1)).toEqual(SPEC.command);
    // Nothing is written into the person's start-up configuration.
    expect(args.join(" ")).not.toMatch(/enable|WantedBy|default\.target/);
  });

  function unit(load: string, active: string, sub: string, pid = 0, job = "", controlPid = 0): CommandResult {
    return { status: load === "not-found" ? 4 : 0, stderr: "", stdout:
      `LoadState=${load}\nActiveState=${active}\nSubState=${sub}\nMainPID=${pid}\nControlPID=${controlPid}\nJob=${job}\n` };
  }
  const absent = unit("not-found", "inactive", "dead");
  const live = unit("loaded", "active", "running", 4321);

  it("starts it once, and stops and forgets it", async () => {
    let active = false;
    const fake = fakeRunner((command, args) => {
      if (args.includes("show")) return active ? live : absent;
      if (command.endsWith("systemd-run")) active = true;
      if (args.includes("stop")) active = false;
      return 0;
    });
    const manager = systemdUserManager(fake.run);
    await manager.start(SPEC);
    await manager.start(SPEC);
    expect(fake.calls.filter((call) => call.command === "/usr/bin/systemd-run")).toHaveLength(1);
    expect(await manager.running(SPEC)).toBe(true);
    await manager.stop(SPEC);
    expect(await manager.running(SPEC)).toBe(false);
    expect(fake.calls.map((call) => [call.command, ...call.args].join(" "))).toContain(
      `/usr/bin/systemctl --user stop ${SPEC.name}.service`,
    );
  });

  it("says it cannot tell, never that it is not running, when systemd does not answer plainly", async () => {
    expect(await systemdUserManager(fakeRunner(() => absent).run).running(SPEC)).toBe(false);
    // No answer in time, a user manager it cannot reach, any other answer: unknown.
    for (const status of [null, 0, 1, 3, 4, 5]) {
      const fake = fakeRunner(() => status);
      await expect(systemdUserManager(fake.run).running(SPEC), String(status)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    }
  });

  it("says when systemd would not start it", async () => {
    const fake = fakeRunner((command, args) => (args.includes("show") ? absent : command.endsWith("systemd-run") ? 1 : 0));
    await expect(systemdUserManager(fake.run).start(SPEC)).rejects.toThrow(/systemd-run failed/);
  });

  it("uses the unit status from a working manager without querying the bus owner", async () => {
    for (const [reply, expected] of [[live, "running"], [absent, "inactive"],
      [unit("loaded", "inactive", "dead"), "idle"], [unit("loaded", "active", "exited"), "idle"]] as const) {
      const fake = fakeRunner(() => reply);
      expect(await systemdUserManager(fake.run).unitState!(SPEC)).toBe(expected);
      expect(fake.calls.map(call => call.args)).toEqual([["--user", "show", "--all",
        "--property=LoadState,ActiveState,SubState,MainPID,ControlPID,Job", SPEC.name + ".service"]]);
    }
  });

  it("keeps a starting unit, a queued job and a live control process out of idle recovery", async () => {
    for (const reply of [unit("loaded", "activating", "auto-restart"), unit("loaded", "inactive", "dead", 0, "17"),
      unit("loaded", "inactive", "dead", 0, "", 77)]) {
      const fake = fakeRunner(() => reply);
      await expect(systemdUserManager(fake.run).start(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
      expect(fake.calls).toHaveLength(1);
    }
  });

  it("requires both an unowned bus name and a missing private socket after a failed unit query", async () => {
    const runtime = mkdtempSync(join(tmpdir(), "market-systemd-"));
    let owner = "b true";
    const manager = systemdUserManager(async (_command, args) => args.includes("show")
      ? { status: 1, stdout: "", stderr: "" }
      : { status: 0, stdout: owner, stderr: "" }, [runtime]);
    try {
      await expect(manager.running(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
      owner = "b false";
      expect(await manager.unitState!(SPEC)).toBe("no-manager");
      expect(await manager.running(SPEC)).toBe(false);
      mkdirSync(join(runtime, "systemd"));
      writeFileSync(join(runtime, "systemd", "private"), "");
      await expect(manager.running(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
      await expect(manager.start(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    } finally { rmSync(runtime, { recursive: true, force: true }); }
  });

  it("parses ExecStartEx and ExecStart commands and detects upgraded unit commands", async () => {
    const exOut = [
      `ExecStartEx={ path=/opt/AgenC Desktop/node ; argv[]="/opt/AgenC Desktop/node" "/opt/AgenC Desktop/resources/service.mjs" "serve" "--unlock-socket" "/tmp/w/old\\"1.open" ; ignore_errors=no }`,
      `ExecStart={ path=/opt/AgenC ; argv[]=/opt/AgenC/node /opt/AgenC/service.mjs ; ignore_errors=no }`,
    ].join("\n");
    expect(parseSystemdExecCommand(exOut)).toEqual([
      "/opt/AgenC Desktop/node",
      "/opt/AgenC Desktop/resources/service.mjs",
      "serve",
      "--unlock-socket",
      '/tmp/w/old"1.open',
    ]);
    const mixedExOut = `ExecStartEx={ path=/usr/bin/node ; argv[]=/usr/bin/node "/opt/AgenC Desktop/resources/service.mjs" serve --network mainnet --unlock-socket /tmp/w/a.open ; flags= }`;
    expect(parseSystemdExecCommand(mixedExOut)).toEqual([
      "/usr/bin/node",
      "/opt/AgenC Desktop/resources/service.mjs",
      "serve",
      "--network",
      "mainnet",
      "--unlock-socket",
      "/tmp/w/a.open",
    ]);
    expect(parseSystemdExecCommand(
      "ExecStartEx=\nExecStart={ path=/opt/node/bin/node ; argv[]=/opt/node/bin/node /app/service.mjs serve --unlock-socket /tmp/w/x.open ; ignore_errors=no }\n",
    )).toEqual(["/opt/node/bin/node", "/app/service.mjs", "serve", "--unlock-socket", "/tmp/w/x.open"]);
    expect(parseSystemdExecCommand("ExecStartEx=\nExecStart=\n")).toBeNull();
    expect(parseSystemdExecCommand('ExecStartEx={ argv[]="/unclosed }')).toBeNull();

    expect(unlockSocketFromCommand(["node", "s.mjs", "--unlock-socket", "/tmp/w/a.open"])).toBe("/tmp/w/a.open");
    expect(unlockSocketFromCommand(["node", "s.mjs", "--unlock-socket=/tmp/w/b.open"])).toBe("/tmp/w/b.open");
    expect(unlockSocketFromCommand(["node", "s.mjs"])).toBeNull();

    const sameStdout = `ExecStartEx={ argv[]="${SPEC.command.join('" "')}" ; ignore_errors=no }\n`;
    const oldStdout = `ExecStartEx={ argv[]="/opt/node/bin/node" "/app-v0.1.29/service.mjs" "serve" "--network" "mainnet" "--unlock-socket" "/tmp/w/old.open" ; ignore_errors=no }\n`;

    const sameMgr = systemdUserManager(fakeRunner(() => ({ status: 0, stdout: sameStdout, stderr: "" })).run);
    expect(await backgroundCommandState(sameMgr, SPEC)).toEqual({ match: "same", runningCommand: SPEC.command });

    const diffMgr = systemdUserManager(fakeRunner(() => ({ status: 0, stdout: oldStdout, stderr: "" })).run);
    expect(await backgroundCommandState(diffMgr, SPEC)).toEqual({
      match: "different",
      runningCommand: ["/opt/node/bin/node", "/app-v0.1.29/service.mjs", "serve", "--network", "mainnet", "--unlock-socket", "/tmp/w/old.open"],
    });

    const missingMgr = systemdUserManager(fakeRunner(() => ({ status: 4, stdout: "", stderr: "" })).run);
    expect(await backgroundCommandState(missingMgr, SPEC)).toEqual({ match: "unknown", runningCommand: null });

    const brokenMgr = systemdUserManager(fakeRunner(() => 1).run);
    await expect(brokenMgr.command!(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    expect(await backgroundCommandState(brokenMgr, SPEC)).toEqual({ match: "unknown", runningCommand: null });
  });
});

describe("on macOS", () => {
  it("writes a launchd agent of paths only, in the app's own folder, and loads it into the login session", async () => {
    const folder = mkdtempSync(join(tmpdir(), "agenc-market-launchd-"));
    const spec = { ...SPEC, folder };
    let loaded = false;
    const fake = fakeRunner((_command, args) => {
      if (args[0] === "print") return loaded ? 0 : 113;
      if (args[0] === "bootstrap") loaded = true;
      if (args[0] === "bootout") loaded = false;
      return 0;
    });
    const manager = launchdManager(fake.run, 501);
    await manager.start(spec);
    const file = join(folder, `${spec.name}.plist`);
    expect(fake.calls.at(-1)).toEqual({ command: "/bin/launchctl", args: ["bootstrap", "gui/501", file] });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const plist = readFileSync(file, "utf8");
    expect(plist).toBe(launchdPlist(spec));
    expect(plist).toContain(`<string>${spec.name}</string>`);
    expect(plist).toContain("<key>SuccessfulExit</key>\n    <false/>");
    expect(plist).toContain(`<string>${join(folder, `${spec.name}.log`)}</string>`);
    expect(await manager.running(spec)).toBe(true);
    await manager.stop(spec);
    expect(fake.calls.at(-1)).toEqual({ command: "/bin/launchctl", args: ["bootout", `gui/501/${spec.name}`] });
    expect(() => statSync(file)).toThrow();
  });

  it("says it cannot tell, never that it is not loaded, when launchd does not answer plainly", async () => {
    expect(await launchdManager(fakeRunner(() => 113).run, 501).running(SPEC)).toBe(false);
    expect(await launchdManager(fakeRunner(() => 0).run, 501).running(SPEC)).toBe(true);
    for (const status of [null, 1, 5]) {
      await expect(launchdManager(fakeRunner(() => status).run, 501).running(SPEC), String(status)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    }
  });

  it("escapes what it writes", () => {
    expect(launchdPlist({ ...SPEC, command: ["/a & b/<node>"] })).toContain("<string>/a &amp; b/&lt;node&gt;</string>");
  });
});

describe("which process runs the service", () => {
  const printed = (stdout: string, status = 0) => async (): Promise<CommandResult> => ({ status, stdout, stderr: "" });

  it("is read from systemd's MainPID, and is none when the unit does not run", async () => {
    expect(await systemdUserManager(printed("4321\n")).pid!(SPEC)).toBe(4321);
    expect(await systemdUserManager(printed("0\n")).pid!(SPEC)).toBeNull();
    for (const result of [printed("", 1), printed(""), printed("unreadable")]) {
      await expect(systemdUserManager(result).pid!(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    }
  });

  it("is read from launchd's print, and is none when the job is not loaded or not running", async () => {
    const running = "gui/501/ai.tetsuo.agenc-market.x = {\n\tactive count = 1\n\tstate = running\n\tpid = 9876\n}\n";
    expect(await launchdManager(printed(running), 501).pid!(SPEC)).toBe(9876);
    expect(await launchdManager(printed("gui/501/x = {\n\tstate = not running\n}\n"), 501).pid!(SPEC)).toBeNull();
    expect(await launchdManager(printed("", 113), 501).pid!(SPEC)).toBeNull();
    for (const result of [printed("", 1), printed("state = spawning"), printed("")]) {
      await expect(launchdManager(result, 501).pid!(SPEC)).rejects.toBeInstanceOf(ServiceStatusUnknown);
    }
  });
});

describe("which service manager", () => {
  const all = () => true;
  it("is systemd where a user manager can be reached, launchd on macOS, and Task Scheduler on Windows", () => {
    expect(personServiceManager("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, all)?.kind).toBe("systemd");
    expect(personServiceManager("linux", { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" }, all)?.kind).toBe("systemd");
    expect(personServiceManager("linux", {}, path => path.startsWith("/usr/bin/"))).toBeNull();
    const privateSocket = (path: string) => path.startsWith("/usr/bin/") || path === "/run/qa/systemd/private";
    expect(personServiceManager("linux", { XDG_RUNTIME_DIR: "/run/qa" }, privateSocket)?.kind).toBe("systemd");
    expect(personServiceManager("linux", { XDG_RUNTIME_DIR: "/run/user/1000" }, (path) => !path.endsWith("systemd-run"))).toBeNull();
    expect(personServiceManager("darwin", {}, all)?.kind).toBe("launchd");
    expect(personServiceManager("win32", {}, all)).toBeNull();
  });
});

describe("whether the app uses one at all", () => {
  it("not when asked not to, and not from an AppImage, whose files go away when it closes", () => {
    expect(marketBackgroundAllowed("mainnet", { AGENC_MARKET_BACKGROUND: "off" })).toBe(false);
    expect(marketBackgroundAllowed("mainnet", { APPIMAGE: "/home/person/AgenC.AppImage" })).toBe(false);
    expect(marketBackgroundAllowed("sandbox", { AGENC_MARKET_BACKGROUND: "practice", APPIMAGE: "/home/person/AgenC.AppImage" })).toBe(false);
    expect(marketBackgroundManager({}, "win32")).toBeNull();
  });

  it("keeps the manager even then, so a wallet an earlier start left there can be stopped", () => {
    const bus = { XDG_RUNTIME_DIR: "/run/user/1000", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus" };
    const exists = (path: string): boolean => path === "/usr/bin/systemd-run" || path === "/usr/bin/systemctl" || path === "/run/user/1000/bus";
    expect(personServiceManager("linux", bus, exists)?.kind).toBe("systemd");
    expect(marketBackgroundManager({ ...bus, AGENC_MARKET_BACKGROUND: "off" }, "linux", exists)?.kind).toBe("systemd");
    expect(marketBackgroundManager({ ...bus, APPIMAGE: "/home/person/AgenC.AppImage" }, "linux", exists)?.kind).toBe("systemd");
  });

  it("for real money, and for practice money only when asked to, so play jobs never go on spending after the app closes", () => {
    expect(marketBackgroundAllowed("mainnet", {})).toBe(true);
    expect(marketBackgroundAllowed("sandbox", {})).toBe(false);
    expect(marketBackgroundAllowed("sandbox", { AGENC_MARKET_BACKGROUND: " Practice " })).toBe(true);
  });
});
