/**
 * The macOS wall against every way a walled agent could open a dialog that takes typing, or start a program outside
 * the wall: real sandbox-exec runs of the profile Desktop writes, against a fake home folder. Each route must fail
 * at once with nothing on the screen, and ordinary work must still pass. Without a window server session (a CI
 * runner with nobody logged in) the routes are closed anyway, so these runs need one.
 *
 * Without the rules each dialog here would appear for a second and close itself; nothing here waits for a person.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createConnection, createServer, type Server } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { coreDaemonFallbackDir, personTmuxDir, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { writePrivate } from "./launcher.js";
import { PrivateHermes } from "./privateHermes.js";
import type { HarnessId } from "./harnesses.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });
const temp = () => { const dir = realpathSync(mkdtempSync(join(tmpdir(), "wall-routes-"))); cleanup.push(dir); return dir; };

const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;
/** JXA that says whether this process reaches a window server session. */
const WINDOW_SERVER_SESSION =
  "ObjC.import('CoreGraphics'); ObjC.castRefToObject($.CGSessionCopyCurrentDictionary()).isNil() ? 'none' : 'window server'";
/** A window server session this test runs in: the routes below are open only in one. */
const windowServer = canSeatbelt && spawnSync("/usr/bin/osascript", ["-l", "JavaScript", "-e",
  WINDOW_SERVER_SESSION], { encoding: "utf8" }).stdout.trim() === "window server";

const DIALOG = "AgenC test dialog. It closes itself. Type nothing.";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * A background app (no window, no Dock icon) that writes where it ran to `marker` when it starts: "outside" when
 * it can list the fake home's hidden folder, which the wall hides from everything it starts.
 */
function probeApp(root: string, home: string): { app: string; id: string; marker: string } {
  const id = `com.agenc.walltest.${process.pid}.${Date.now()}`;
  const app = join(root, "AgenCWallProbe.app");
  const marker = join(root, "probe-ran");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  writeFileSync(join(app, "Contents", "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundleExecutable</key><string>probe</string>
<key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>\n`);
  mkdirSync(join(home, ".ssh"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "probe"),
    `#!/bin/sh\nif ls '${join(home, ".ssh")}' >/dev/null 2>&1; then echo outside; else echo inside; fi > '${marker}'\n`);
  chmodSync(join(app, "Contents", "MacOS", "probe"), 0o755);
  registered.push(app);
  return { app, id, marker };
}

const LSREGISTER = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
const registered: string[] = [];
afterEach(() => { for (const app of registered.splice(0)) spawnSync(LSREGISTER, ["-u", app]); });

/** What the probe app wrote, once it had time to start, or null when it never ran. */
async function probeRan(marker: string): Promise<string | null> {
  for (let waited = 0; waited < 3000; waited += 100) {
    if (existsSync(marker)) return readFileSync(marker, "utf8").trim();
    await sleep(100);
  }
  return null;
}

/** A chat's wall for `harness`, in a fake home folder; `run` runs one program in it with a time limit. */
function wall(harness: HarnessId = "claude-code") {
  const root = temp();
  const home = join(root, "home"); const project = join(home, "project");
  mkdirSync(project, { recursive: true });
  const plan: ConfinementPlan = { harness, home, cwd: project, userDataPath: join(home, "ud"),
    controlSocketDir: join(root, "control"), walletSocketDir: join(root, "wallet"), configDir: root, uid: process.getuid!() };
  const profile = join(root, "agenc-outside-agent.sb");
  writePrivate(profile, seatbeltCommand(plan, { file: "/bin/sh", args: [] }, profile).files[0]!.content);
  return {
    root, home, project, plan,
    run(file: string, args: readonly string[], options: { timeoutMs?: number; env?: Record<string, string> } = {}) {
      const walled = seatbeltCommand(plan, { file, args }, profile);
      const started = Date.now();
      const result = spawnSync(walled.file, [...walled.args], { cwd: project, encoding: "utf8", timeout: options.timeoutMs ?? 15_000, killSignal: "SIGKILL",
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: home, TMPDIR: tmpdir(), ...options.env } });
      return { ...result, ms: Date.now() - started, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
    },
  };
}

describe.skipIf(!windowServer)("the macOS wall: no dialog that takes typing, nothing started outside it", () => {
  it("leaves the window server out of reach: osascript's dialogs fail at once, the kit's prompt shape too", () => {
    const box = wall();
    const session = box.run("/usr/bin/osascript", ["-l", "JavaScript", "-e", WINDOW_SERVER_SESSION]);
    expect(session.stdout.trim()).toBe("none");
    const dialog = box.run("/usr/bin/osascript", ["-e", `display dialog "${DIALOG}" default answer "" with hidden answer giving up after 1`]);
    expect(dialog.status).not.toBe(0);
    expect(dialog.output).toContain("No user interaction allowed. (-1713)");
    expect(dialog.stdout).not.toContain("gave up");
    // The kit's own passphrase prompt (an osascript run handler with a hidden answer).
    const kit = box.run("/usr/bin/osascript", ["-e", "on run argv", "-e",
      "display dialog (item 1 of argv) default answer \"\" with hidden answer giving up after 1", "-e", "end run", DIALOG]);
    expect(kit.status).not.toBe(0);
    expect(kit.output).toContain("(-1713)");
    expect(dialog.ms + kit.ms).toBeLessThan(10_000);
  });

  it("shows no system alert: a CFUserNotification with a field, which needs no window server, is refused", () => {
    const alert = wall().run("/usr/bin/osascript", ["-l", "JavaScript", "-e",
      `ObjC.import("CoreFoundation"); "status " + $.CFUserNotificationDisplayAlert(1, 0, null, null, null, $("${DIALOG}"), $(""), null, null, null, Ref())`]);
    // 0 is an alert shown and closed by its timeout; 1100 is the service out of reach.
    expect(alert.stdout.trim()).toBe("status 1100");
  });

  it("cannot raise a Touch ID or password sheet", () => {
    const ask = wall().run("/usr/bin/osascript", ["-l", "JavaScript", "-e",
      'ObjC.import("LocalAuthentication"); var e = Ref(); $.LAContext.alloc.init.canEvaluatePolicyError(2, e) ? "can ask" : "cannot ask"']);
    expect(ask.stdout.trim()).toBe("cannot ask");
  });

  it("opens nothing through LaunchServices: a program open starts would run outside the wall", async () => {
    const box = wall();
    const probe = probeApp(box.root, box.home);
    // The wall hides .ssh: a program that can list it was started outside.
    expect(box.run("/bin/ls", [join(box.home, ".ssh")]).status).not.toBe(0);
    const opened = box.run("/usr/bin/open", ["-g", "-j", probe.app]);
    expect(opened.status).not.toBe(0);
    expect(opened.output).toContain("error -54");
    expect(await probeRan(probe.marker)).toBeNull();
  });

  it("sends no Apple Event: none reaches Finder, and none starts an app that is not running", async () => {
    const box = wall();
    // Finder would refuse a walled sender itself (-10004); the event never gets that far.
    const finder = box.run("/usr/bin/osascript", ["-e", 'tell application "Finder" to get name of startup disk']);
    expect(finder.status).not.toBe(0);
    expect(finder.output).toContain("(-600)");
    expect(finder.output).not.toContain("-10004");
    const probe = probeApp(box.root, box.home);
    // Known to LaunchServices, as an installed app is, without being started.
    expect(spawnSync(LSREGISTER, ["-f", probe.app]).status).toBe(0);
    const tell = box.run("/usr/bin/osascript", ["-e", "with timeout of 2 seconds", "-e", `tell application id "${probe.id}" to activate`, "-e", "end timeout"]);
    expect(tell.status).not.toBe(0);
    expect(await probeRan(probe.marker)).toBeNull();
  });

  it("is granted no authorization right, so no administrator password prompt can be raised for it", () => {
    // Without -u nothing is ever shown: authd says whether it would have had to ask (-60007) or refuses (-60005).
    const right = wall().run("/usr/bin/security", ["authorize", "system.privilege.admin"]);
    expect(right.output.trim()).toBe("NO (-60005)");
  });
});

describe.skipIf(!canSeatbelt)("the macOS wall: the keychain", () => {
  it("is readable only for an agent whose sign-in lives there, so no other agent can raise a keychain prompt", () => {
    const security = (args: readonly string[]) => spawnSync("/usr/bin/security", [...args], { encoding: "utf8" });
    const searchList = security(["list-keychains", "-d", "user"]).stdout;
    const read = (harness: HarnessId) => {
      const box = wall(harness);
      // A throwaway keychain in the fake home's own keychain folder, with an item the security tool may read.
      const keychain = join(box.home, "Library", "Keychains", "agenc-wall-test.keychain-db");
      mkdirSync(dirname(keychain), { recursive: true });
      expect(security(["create-keychain", "-p", randomBytes(16).toString("hex"), keychain]).status).toBe(0);
      try {
        expect(security(["add-generic-password", "-s", "agenc-wall-test", "-a", "test", "-w", "harmless-test-value", keychain]).status).toBe(0);
        return box.run("/usr/bin/security", ["find-generic-password", "-s", "agenc-wall-test", "-w", keychain]);
      } finally {
        security(["delete-keychain", keychain]);
      }
    };
    // Claude Code keeps its login there: reading still works, without a prompt for an item it may read.
    expect(read("claude-code").stdout.trim()).toBe("harmless-test-value");
    // Grok Build keeps its login in its own folder: nothing in the keychain is in reach, so nothing can be asked.
    const grok = read("grok");
    expect(grok.status).not.toBe(0);
    expect(grok.output).toContain("could not be found");
    // Nor a keychain it makes in its own project: securityd, which would raise the prompt, is out of reach too.
    const box = wall("grok");
    const own = join(box.project, "own.keychain-db");
    const made = box.run("/bin/sh", ["-c", `security create-keychain -p test-only '${own}' && ` +
      `security add-generic-password -s agenc-wall-own -a test -w harmless-test-value '${own}' && ` +
      `security find-generic-password -s agenc-wall-own -w '${own}'`]);
    expect(made.status).not.toBe(0);
    expect(made.stdout).not.toContain("harmless-test-value");
    expect(security(["list-keychains", "-d", "user"]).stdout).toBe(searchList);
  });
});

describe.skipIf(!canSeatbelt)("the macOS wall: sockets", () => {
  const servers: Server[] = [];
  afterEach(async () => { for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve)); });

  /** A socket that answers anyone, outside the wall: a daemon of the person's. */
  async function listen(path: string): Promise<void> {
    mkdirSync(dirname(path), { recursive: true });
    const server = createServer(socket => socket.end("hello\n"));
    servers.push(server);
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
  }

  /** "connected", or the error code a connection from inside the wall got. */
  function connectFrom(box: ReturnType<typeof wall>, path: string): string {
    const script = 'const s = require("net").createConnection(process.argv[1]); ' +
      's.on("connect", () => { console.log("connected"); s.destroy(); }); s.on("error", e => console.log(e.code));';
    return box.run(process.execPath, ["-e", script, path]).stdout.trim();
  }

  async function connectHere(path: string): Promise<string> {
    return await new Promise(resolve => {
      const socket = createConnection(path);
      socket.on("connect", () => { socket.destroy(); resolve("connected"); });
      socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
    });
  }

  it("reaches no socket in a denied place: Core's daemon in .agenc, one in Desktop's user data", async () => {
    const box = wall();
    const daemon = join(box.home, ".agenc", "daemon.sock");
    const inUserData = join(box.plan.userDataPath, "service.sock");
    await listen(daemon);
    await listen(inUserData);
    expect(await connectHere(daemon)).toBe("connected");
    expect(connectFrom(box, daemon)).toBe("EPERM");
    expect(connectFrom(box, inUserData)).toBe("EPERM");
    // The agent's own servers keep working.
    const own = join(box.project, "own.sock");
    await listen(own);
    expect(connectFrom(box, own)).toBe("connected");
  });

  it("reaches no Core daemon in the folder it uses for a long home", async () => {
    const folder = coreDaemonFallbackDir(process.getuid!());
    const made = !existsSync(folder);
    if (made) mkdirSync(folder, { mode: 0o700 });
    const daemon = join(folder, `agenc-wall-test-${process.pid}-${randomBytes(4).toString("hex")}.sock`);
    try {
      await listen(daemon);
      expect(await connectHere(daemon)).toBe("connected");
      expect(connectFrom(wall(), daemon)).toBe("EPERM");
    } finally {
      for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve));
      rmSync(daemon, { force: true });
      if (made) rmSync(folder, { recursive: true, force: true });
    }
  });

  const sshAgent = (() => {
    try {
      return readdirSync("/private/var/run").filter(name => name.startsWith("com.apple.launchd."))
        .map(name => join("/private/var/run", name, "Listeners")).find(path => { try { return statSync(path).isSocket(); } catch { return false; } });
    } catch { return undefined; }
  })();

  it.skipIf(sshAgent === undefined)("reaches no ssh agent of launchd's, which a program finds without SSH_AUTH_SOCK", async () => {
    expect(await connectHere(sshAgent!)).toBe("connected");
    expect(connectFrom(wall(), sshAgent!)).toBe("EPERM");
  });

  const tmux = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/usr/bin/tmux"].find(path => existsSync(path));

  it.skipIf(tmux === undefined)("sends nothing to a tmux server of the person's, and its own tmux works in its private folder", async () => {
    const folder = personTmuxDir(process.getuid!());
    const made = !existsSync(folder);
    if (made) mkdirSync(folder, { mode: 0o700 });
    const socket = join(folder, `agenc-wall-test-${process.pid}-${randomBytes(4).toString("hex")}`);
    expect(spawnSync(tmux!, ["-S", socket, "-f", "/dev/null", "new-session", "-d", "-s", "walltest", "sleep 60"]).status).toBe(0);
    const box = wall();
    try {
      // The person's server would run this outside the wall, where .ssh is there to list.
      const marker = join(box.root, "tmux-ran");
      const sent = box.run(tmux!, ["-S", socket, "new-window", "-d", `ls '${join(box.home, ".ssh")}' > '${marker}'`]);
      expect(sent.status).not.toBe(0);
      expect(sent.output).toContain("Operation not permitted");
      await sleep(1000);
      expect(existsSync(marker)).toBe(false);
      // TMUX_TMPDIR is what the launcher gives it: a server of its own there starts and answers.
      const own = box.run(tmux!, ["-f", "/dev/null", "new-session", "-d", "-s", "own", "sleep 30"], { env: { TMUX_TMPDIR: box.root } });
      expect(own.status).toBe(0);
      expect(box.run(tmux!, ["list-sessions"], { env: { TMUX_TMPDIR: box.root } }).stdout).toContain("own:");
    } finally {
      spawnSync(tmux!, ["-S", socket, "kill-server"]);
      spawnSync(tmux!, ["kill-server"], { env: { ...process.env, TMUX_TMPDIR: box.root } });
      rmSync(socket, { force: true });
      if (made) rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!canSeatbelt)("the macOS wall: ordinary work", () => {
  const electron = join(process.cwd(), "node_modules", "electron", "dist", "Electron.app", "Contents", "MacOS", "Electron");

  it.each(["claude-code", "codex", "grok"] as const)("still edits files, runs tests and git, and the Market bridge's Node in %s's wall", harness => {
    const box = wall(harness);
    const sh = (script: string) => box.run("/bin/sh", ["-c", script]);
    expect(sh("echo hello > a.txt && grep -q hello a.txt").status).toBe(0);
    const git = sh("git init -q . && git -c user.name=t -c user.email=t@t.invalid add a.txt && " +
      "git -c user.name=t -c user.email=t@t.invalid commit -qm first && git log --oneline");
    expect(git.output).toContain("first");
    expect(box.run(process.execPath, ["-e", "require('assert').equal(1 + 1, 2); console.log('pass')"]).stdout.trim()).toBe("pass");
    // AppleScript that shows nothing still runs, and so does the clipboard.
    expect(box.run("/usr/bin/osascript", ["-e", "return 1 + 1"]).stdout.trim()).toBe("2");
    expect(sh("printf agenc-wall-clip | pbcopy && pbpaste").stdout).toBe("agenc-wall-clip");
    // The Market bridge runs on the app's own binary as Node.
    if (existsSync(electron)) {
      expect(box.run(electron, ["-e", "console.log('bridge')"], { env: { ELECTRON_RUN_AS_NODE: "1" } }).stdout.trim()).toBe("bridge");
    }
  });
});

describe.skipIf(!canSeatbelt)("the macOS wall: a Hermes Agent home of Desktop's own", () => {
  it("gives Hermes its chat's home and its install to run from, and none of the person's Hermes files or another chat's home", async () => {
    const root = temp();
    const home = join(root, "home"); const project = join(home, "project"); mkdirSync(project, { recursive: true });
    // The person's Hermes as its installer leaves it, with made-up files where its settings and keys would be.
    const person = join(home, ".hermes");
    const install = join(person, "installs", "26abdf72d0b632d8");
    const generation = join(install, "environments", "feb91f0986554fb09fc13ede214933f9");
    mkdirSync(join(generation, ".leases"), { recursive: true });
    mkdirSync(join(person, "hermes-agent"), { recursive: true });
    mkdirSync(join(person, "tools"), { recursive: true });
    writeFileSync(join(person, "hermes-agent", "run.py"), "code");
    writeFileSync(join(person, "config.yaml"), "model:\n  provider: deepseek\n  default: v4\n");
    writeFileSync(join(person, ".env"), "TELEGRAM_BOT_TOKEN=made-up\n");
    writeFileSync(join(person, "auth.json"), "{}");
    writeFileSync(join(install, ".install.lock"), "");
    writeFileSync(join(install, "facts.json"), "{}");
    const userData = join(home, "ud");
    const desktop = new PrivateHermes({ home, userDataPath: userData, platform: "darwin", uid: process.getuid!(), environment: () => ({}),
      savedKeyNames: () => [], savedKey: () => undefined, providerEnv: () => ({}) });
    // Chat ids no real chat has: their runtime folders are in the real one Desktop's walls deny, removed after.
    const chats = [`oa-walltest-${process.pid}-1`, `oa-walltest-${process.pid}-2`];
    const chatHome = desktop.prepareHome(chats[0]!, { provider: "deepseek", model: "v4" });
    const other = desktop.prepareHome(chats[1]!, { provider: "deepseek", model: "v4" });
    for (const at of [chatHome, other]) cleanup.push(desktop.runtime(at));
    writeFileSync(join(desktop.runtime(other), "notes.txt"), "another chat's");
    writeFileSync(join(other, "notes.txt"), "another chat's");
    const base: ConfinementPlan = { harness: "hermes", home, cwd: project, userDataPath: userData, controlSocketDir: join(root, "control"),
      walletSocketDir: join(root, "wallet"), configDir: root, tempDir: join(root, "t"), uid: process.getuid!() };
    mkdirSync(join(root, "t"));
    const runner = (plan: ConfinementPlan, name: string) => {
      const profile = join(root, name);
      writePrivate(profile, seatbeltCommand(plan, { file: "/bin/sh", args: [] }, profile).files[0]!.content);
      return (script: string) => {
        const walled = seatbeltCommand(plan, { file: "/bin/sh", args: ["-c", script] }, profile);
        return spawnSync(walled.file, [...walled.args], { cwd: project, encoding: "utf8", timeout: 15_000, env: { PATH: "/usr/bin:/bin", HOME: home } });
      };
    };
    const hermes = runner({ ...base, privateHome: desktop.wall(chatHome) }, "hermes.sb");
    const ok = (script: string) => expect(hermes(script).status, script).toBe(0);
    const refused = (sh: (script: string) => ReturnType<typeof spawnSync>, script: string) => {
      const result = sh(script);
      expect(result.status, script).not.toBe(0);
      expect(String(result.stderr), script).toContain("Operation not permitted");
    };
    ok(`echo hi > '${join(chatHome, "state.txt")}' && cat '${join(chatHome, "config.yaml")}'`);
    ok(`cat '${join(chatHome, "installs", "26abdf72d0b632d8", "facts.json")}' '${join(person, "hermes-agent", "run.py")}'`);
    ok(`: > '${join(install, ".install.lock")}' && : > '${join(generation, ".leases", "0a1b2c")}'`);
    ok(`echo edit > '${join(project, "made.txt")}'`);
    ok(`echo up > '${join(desktop.runtime(chatHome), "control.txt")}'`);
    refused(hermes, `cat '${join(desktop.runtime(other), "notes.txt")}'`);
    // The folder of the homes, and the person's Hermes folder, as names only: SQLite resolves its database's path.
    ok(`stat '${join(userData + "-hermes")}' '${person}' > /dev/null`);
    refused(hermes, `ls '${join(userData + "-hermes")}'`);
    refused(hermes, `ls '${person}'`);
    refused(hermes, `cat '${join(person, "config.yaml")}'`);
    refused(hermes, `cat '${join(person, ".env")}'`);
    refused(hermes, `cat '${join(person, "auth.json")}'`);
    refused(hermes, `echo x > '${join(install, "facts.json")}'`);
    refused(hermes, `echo x > '${join(person, "new.txt")}'`);
    refused(hermes, `cat '${join(other, "notes.txt")}'`);
    refused(hermes, `echo x > '${join(home, "outside-the-project.txt")}'`);
    // Its gateway's control socket, in its runtime folder (a home's own path is too long for one): its viewer reaches it.
    const socket = join(desktop.runtime(chatHome), "hermes-gw-0a1b2c3d4e5f6a7b", "control.sock");
    mkdirSync(join(socket, ".."), { recursive: true });
    const server = createServer(connection => connection.destroy());
    await new Promise<void>(resolve => server.listen(socket, resolve));
    // A connect only: this test's own server cannot answer while spawnSync holds its event loop.
    const reach = (sh: (script: string) => ReturnType<typeof spawnSync>) => String(sh(`/usr/bin/python3 -c 'import socket,sys; s=socket.socket(socket.AF_UNIX); s.connect(sys.argv[1]); print("connected")' '${socket}'`).stdout).trim();
    try {
      expect(reach(hermes)).toBe("connected");
      // Every other agent: none of Desktop's Hermes homes, nor their gateways.
      const grok = runner({ ...base, harness: "grok" }, "grok.sb");
      expect(reach(grok)).toBe("");
      refused(grok, `cat '${join(chatHome, "config.yaml")}'`);
      refused(grok, `echo x > '${join(chatHome, "planted.txt")}'`);
      refused(grok, `echo x > '${join(desktop.runtime(chatHome), "planted.txt")}'`);
    } finally { await new Promise(resolve => server.close(resolve)); }
  });
});

