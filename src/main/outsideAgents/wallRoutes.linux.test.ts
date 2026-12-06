/**
 * The Linux wall against every way a walled agent could open a window or a dialog that takes typing, have another
 * program ask for the person's password, start a program outside the wall, or use another program's socket: real
 * bubblewrap runs of the command Desktop builds, against a fake home folder. Routes that need a service of this
 * computer (the system bus, Docker, sshd) run where that service is there and are skipped elsewhere.
 *
 * Nothing here reaches the person's own display or session: a test dialog goes to a private X server started here and
 * closes itself, and a service is only connected to, never asked to do anything.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { createConnection, createServer, type Server } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { ABSTRACT_SOCKET_SCOPE, bubblewrapCommand, findScopeStep, LINUX_RUN_DENIED, movedInputMethodPaths, outsideAgentEnv, type ConfinementPlan, type ScopeStep } from "./confinement.js";
import type { HarnessId } from "./harnesses.js";

const canBwrap = process.platform === "linux" && existsSync("/usr/bin/bwrap") &&
  spawnSync("/usr/bin/bwrap", ["--unshare-pid", "--bind", "/", "/", "--proc", "/proc", "--", "/bin/true"]).status === 0;

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });
// Outside /tmp, which the wall replaces with an empty one, and short enough for a socket path.
const temp = () => {
  const dir = mkdtempSync(join(existsSync("/var/tmp") ? "/var/tmp" : join(import.meta.dirname, "..", "..", ".."), "agenc-wall-"));
  cleanup.push(dir);
  return dir;
};

/** The step each interpreter runs, where this computer has that interpreter and Landlock scopes. */
const scopeSteps = (Object.keys(ABSTRACT_SOCKET_SCOPE) as Array<keyof typeof ABSTRACT_SOCKET_SCOPE>).flatMap(name => {
  const runner = ABSTRACT_SOCKET_SCOPE[name];
  const step = findScopeStep((file, args) => file === runner.file && existsSync(file)
    ? spawnSync(file, [...args], { encoding: "utf8" }).stdout : null);
  return step === null ? [] : [[name, step] as const];
});

/** A chat's wall for `harness` in a fake home folder; `run` runs one program in it with a time limit. */
function wall(harness: HarnessId = "claude-code", options: { scope?: ScopeStep | null; homeAsProject?: boolean } = {}) {
  const root = temp();
  const home = join(root, "home"); const project = options.homeAsProject === true ? home : join(home, "project");
  for (const dir of [project, join(root, "control"), join(root, "config")]) mkdirSync(dir, { recursive: true });
  const plan: ConfinementPlan = { harness, home, cwd: project, userDataPath: join(home, "ud"), controlSocketDir: join(root, "control"),
    walletSocketDir: join(root, "wallet"), configDir: join(root, "config"), uid: process.getuid!() };
  return {
    root, home, project, plan,
    run(file: string, args: readonly string[], run: { env?: Record<string, string>; timeoutMs?: number } = {}) {
      const walled = bubblewrapCommand(plan, { file, args }, options.scope === undefined ? {} : { scope: options.scope });
      const result = spawnSync(walled.file, walled.args, { cwd: project, encoding: "utf8", timeout: run.timeoutMs ?? 20_000, killSignal: "SIGKILL",
        env: { PATH: "/usr/bin:/bin", HOME: home, ...run.env } });
      return { ...result, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
    },
  };
}

const servers: Server[] = [];
afterEach(async () => { for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve)); });

/** A socket that answers anyone, outside the wall: a server of the person's. */
async function listen(name: string): Promise<void> {
  const server = createServer(socket => { socket.on("error", () => {}); socket.end("hello\n"); });
  servers.push(server);
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(name, resolve); });
}

async function connectHere(name: string): Promise<string> {
  return await new Promise(resolve => {
    const socket = createConnection(name);
    socket.on("connect", () => { socket.destroy(); resolve("connected"); });
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
  });
}

/** "connected", or the error code a connection from inside the wall got. An abstract name starts with a NUL. */
function connectFrom(box: ReturnType<typeof wall>, name: string): string {
  // A NUL cannot be in an argument: the walled script puts it back.
  const script = 'const s = require("net").createConnection(process.argv[1].replace(/^@/, "\\0")); ' +
    's.on("connect", () => { console.log("connected"); s.destroy(); }); s.on("error", e => console.log(e.code));';
  const run = box.run(process.execPath, ["-e", script, name.replace(/^\0/, "@")]);
  return run.stdout.trim() || run.output.trim();
}

const abstractName = () => `\0agenc-wall-test-${process.pid}-${randomBytes(4).toString("hex")}`;

describe.skipIf(!canBwrap)("the Linux wall: abstract sockets, an X server's among them", () => {
  it("picks Python, then Perl, and neither where the kernel has no Landlock scopes", () => {
    const abi = (answers: Record<string, string | null>) => (file: string) => answers[file] ?? null;
    expect(findScopeStep(abi({ "/usr/bin/perl": "8", "/usr/bin/python3": "8" }))?.file).toBe("/usr/bin/python3");
    expect(findScopeStep(abi({ "/usr/bin/perl": "6\n" }))?.file).toBe("/usr/bin/perl");
    // Linux 6.10 (ABI 5) has Landlock but no scopes; -1 is Landlock turned off.
    expect(findScopeStep(abi({ "/usr/bin/perl": "5", "/usr/bin/python3": "-1" }))).toBeNull();
    expect(findScopeStep(abi({}))).toBeNull();
  });

  it.skipIf(scopeSteps.length === 0)("is applied by default where the kernel can", () => {
    const args = bubblewrapCommand(wall().plan, { file: "/usr/bin/claude", args: ["-p"] }).args;
    const cli = args.indexOf("/usr/bin/claude");
    expect(args.slice(cli)).toEqual(["/usr/bin/claude", "-p"]);
    const chosen = findScopeStep()!;
    expect(args.slice(args.indexOf("--") + 1, cli)).toEqual([chosen.file, ...chosen.args]);
  });

  it.skipIf(scopeSteps.length === 0).each(scopeSteps)("refuses a socket a program outside made (%s), and keeps the agent's own", async (_name, step) => {
    const outside = abstractName();
    await listen(outside);
    expect(await connectHere(outside)).toBe("connected");
    const box = wall("claude-code", { scope: step });
    expect(connectFrom(box, outside)).toBe("EPERM");
    // Without the scope the same wall reaches it: the network namespace is the person's.
    expect(connectFrom(wall("claude-code", { scope: null }), outside)).toBe("connected");
    // A server the agent starts itself, and its own client: both inside.
    const own = box.run(process.execPath, ["-e", 'const net = require("net"); const name = "\\0agenc-wall-own-" + process.pid; ' +
      'const server = net.createServer(s => s.end("own\\n")).listen(name, () => net.createConnection(name)' +
      '.on("data", d => { console.log(String(d).trim()); server.close(); process.exit(0); }).on("error", e => { console.log(e.code); process.exit(1); }));']);
    expect(own.stdout.trim()).toBe("own");
    // The program still gets its own arguments, environment, exit status and signals.
    const exit = box.run("/bin/sh", ["-c", 'echo "$0 $1 $AGENC_WALL_TEST"; exit 7', "first", "second"], { env: { AGENC_WALL_TEST: "kept" } });
    expect(exit.stdout).toBe("first second kept\n");
    expect(exit.status).toBe(7);
    const signals = (env: Record<string, string>) => box.run("/bin/sh", ["-c", "grep SigIgn /proc/self/status; env | grep -c '^LC_CTYPE=' || true"], { env });
    expect(signals({}).stdout).toBe(spawnSync("/bin/sh", ["-c", "grep SigIgn /proc/self/status; env | grep -c '^LC_CTYPE=' || true"],
      { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).stdout);
    expect(signals({ LC_CTYPE: "C.UTF-8", LANG: "en_US.UTF-8" }).stdout).toMatch(/\n1\n$/);
  });

  // A real X server that admits the person's user without a cookie, as an X11 session's does (xhost +si:localuser).
  // Xvfb is not installed everywhere: AGENC_TEST_XVFB may name one.
  const xvfb = [process.env.AGENC_TEST_XVFB, "/usr/bin/Xvfb"].find((path): path is string => path !== undefined && existsSync(path));
  const zenity = existsSync("/usr/bin/zenity") && existsSync("/usr/bin/xhost");
  it.skipIf(scopeSteps.length === 0 || xvfb === undefined || !zenity)("opens no dialog on an X server that admits the person's user", async () => {
    const display = `:${200 + Math.floor(Math.random() * 600)}`;
    const server = spawnSync("/bin/sh", ["-c", `"$0" ${display} -nolisten tcp -noreset -screen 0 800x600x24 >/dev/null 2>&1 & echo $!`, xvfb!],
      { encoding: "utf8" });
    const pid = Number(server.stdout.trim());
    try {
      for (let waited = 0; waited < 5000 && spawnSync("/usr/bin/xhost", [`+si:localuser:${process.env.USER ?? "nobody"}`],
        { env: { ...process.env, DISPLAY: display } }).status !== 0; waited += 100) await new Promise(resolve => setTimeout(resolve, 100));
      // A program that names the display itself: the wall hands the agent no DISPLAY.
      const dialog = (scope: ScopeStep | null) => wall("claude-code", { scope }).run("/usr/bin/env",
        [`DISPLAY=${display}`, "GDK_BACKEND=x11", "/usr/bin/zenity", "--password", "--title", "AgenC wall test", "--timeout=1"]);
      // Without the scope the dialog appears and closes itself after its second (zenity's exit 5).
      expect(dialog(null).status).toBe(5);
      const walled = dialog(scopeSteps[0]![1]);
      expect(walled.status).not.toBe(5);
      expect(walled.output).toMatch(/Failed to open display|cannot open display/i);
    } finally {
      process.kill(pid, "SIGTERM");
    }
  });
});

describe.skipIf(!canBwrap)("the Linux wall: the environment", () => {
  it("hands the agent no display: a GUI program knows it has no screen", () => {
    // Desktop started from a GNOME session has these; the launcher filters them and bubblewrap unsets them again.
    const session = { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XAUTHORITY: "/run/user/1/.mutter-Xwaylandauth.X",
      GNOME_SETUP_DISPLAY: "unix:/tmp/.X11-unix/X1", XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` };
    const run = wall().run("/bin/sh", ["-c", "env | cut -d= -f1 | sort | tr '\\n' ' '"], { env: outsideAgentEnv(session, "claude-code") });
    for (const name of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "GNOME_SETUP_DISPLAY"]) expect(run.stdout.split(" ")).not.toContain(name);
    // Its runtime folder is its own, and empty.
    expect(run.stdout.split(" ")).toContain("XDG_RUNTIME_DIR");
    const unlaunched = wall().run("/bin/sh", ["-c", 'echo "${DISPLAY-none} ${WAYLAND_DISPLAY-none}"; ls -A "$XDG_RUNTIME_DIR" | wc -l'], { env: session });
    expect(unlaunched.stdout).toBe("none none\n0\n");
  });
});

const isSocket = (path: string) => { try { return statSync(path).isSocket(); } catch { return false; } };
const listed = (folder: string) => { try { return readdirSync(folder); } catch { return []; } };

describe.skipIf(!canBwrap)("the Linux wall: the system bus, polkit and the system's services", () => {
  // Each is a service outside the wall: through the system bus every service that asks polkit, which shows the
  // person a password dialog; polkit's helper checks a password; snapd, libvirt and systemd's own services ask polkit;
  // sshd's local socket starts a login.
  const services = ["/run/dbus/system_bus_socket", "/run/polkit/agent-helper.socket", "/run/snapd.socket", "/run/snapd-snap.socket",
    "/run/libvirt/libvirt-sock", "/run/ssh-unix-local/socket",
    ...listed("/run/systemd").filter(name => name.startsWith("io.systemd.")).map(name => `/run/systemd/${name}`)].filter(isSocket);

  it.skipIf(services.length === 0)("reaches none of the services that ask polkit for the person's password or start a login", async () => {
    const box = wall();
    const answers: Record<string, string> = {};
    for (const socket of services) {
      // Only those that answer anyone here, outside: the others prove nothing.
      if (await connectHere(socket) !== "connected") continue;
      answers[socket] = connectFrom(box, socket);
    }
    expect(Object.keys(answers).length).toBeGreaterThan(0);
    for (const [socket, answer] of Object.entries(answers)) expect([socket, ["ENOENT", "ECONNREFUSED"].includes(answer)]).toEqual([socket, true]);
    // Not even through /var/run, where most programs look for the system bus.
    if (answers["/run/dbus/system_bus_socket"] !== undefined) expect(connectFrom(box, "/var/run/dbus/system_bus_socket")).toBe("ENOENT");
  });

  it("gives the wall a /run of its own: the host's entries at the start, without the denied ones", () => {
    const plan = wall().plan;
    const args = bubblewrapCommand(plan, { file: "/bin/true", args: [] }, { scope: null, runEntries: () => [
      { name: "lock", kind: "dir" }, { name: "utmp", kind: "file" }, { name: "shm", kind: "symlink", target: "/dev/shm" },
      { name: "docker.sock", kind: "file" }, { name: "dbus", kind: "dir" }, { name: "screens", kind: "dir" }, { name: "user", kind: "dir" },
    ] }).args.join(" ");
    expect(args).toContain("--tmpfs /run ");
    for (const kept of ["--bind-try /run/lock /run/lock", "--bind-try /run/utmp /run/utmp", "--symlink /dev/shm /run/shm", "--bind-try /run/user /run/user"]) {
      expect(args).toContain(kept);
    }
    for (const denied of ["/run/docker.sock", "/run/dbus", "/run/screens"]) expect(args).not.toContain(denied);
    expect(args.indexOf(`--tmpfs /run/user/${plan.uid}`)).toBeGreaterThan(args.indexOf("--bind-try /run/user /run/user"));
    // An entry gone between reading /run and the start (a lock or pid file) is left out; the wall still starts.
    const box = wall();
    const gone = bubblewrapCommand(box.plan, { file: "/bin/echo", args: ["started"] }, { scope: null,
      runEntries: () => [{ name: "lock", kind: "dir" }, { name: `agenc-wall-test-gone-${process.pid}`, kind: "file" }],
      devices: () => ["kvm", `nvidia${9000 + (process.pid % 1000)}`] });
    expect(spawnSync(gone.file, gone.args, { cwd: box.project, encoding: "utf8", env: { PATH: "/usr/bin:/bin" } }).stdout).toBe("started\n");
    // The real one: everything the host has, but the denied names, and systemd's folder trimmed.
    const inside = wall().run("/bin/ls", ["-A", "/run"]).stdout.trim().split("\n").sort();
    expect(inside).toEqual(listed("/run").filter(name => !(LINUX_RUN_DENIED as readonly string[]).includes(name)).sort());
  });

  it("keeps what ordinary programs read there: name resolution, the journal, user records", async () => {
    const box = wall();
    const resolv = box.run("/bin/cat", ["/etc/resolv.conf"]);
    expect(resolv.status).toBe(0);
    expect(resolv.stdout).toBe(readFileSync("/etc/resolv.conf", "utf8"));
    expect(box.run("/usr/bin/getent", ["passwd", String(process.getuid!())]).stdout).toContain(`:${process.getuid!()}:`);
    for (const socket of ["/run/systemd/journal/socket", "/run/systemd/journal/stdout"].filter(isSocket)) {
      expect(connectFrom(box, socket)).toBe(await connectHere(socket));
    }
    expect(box.run("/bin/ls", ["-A", "/run/systemd/userdb"]).stdout.trim().split("\n").filter(Boolean).sort())
      .toEqual(listed("/run/systemd/userdb").sort());
    // systemd's own sign that it runs this computer, which programs check before they talk to it: systemctl then says
    // it cannot reach systemd, not that the computer has none.
    if (existsSync("/run/systemd/system")) {
      expect(box.run("/bin/sh", ["-c", "test -d /run/systemd/system && echo booted"]).stdout).toBe("booted\n");
      expect(box.run("/bin/systemctl", ["--no-ask-password", "start", "agenc-wall-test-none.service"]).output).not.toContain("has not been booted with systemd");
    }
  });

  it("runs no pkexec or sudo: no new privileges, so neither asks anyone", () => {
    // Closed before this wall's service rules too (bubblewrap sets no-new-privileges); kept here as a guard.
    const box = wall();
    expect(box.run("/bin/grep", ["NoNewPrivs", "/proc/self/status"]).stdout).toMatch(/NoNewPrivs:\s+1/);
    // Only where the system bus is out of reach too, so that a pkexec that did ask could ask no one.
    if (existsSync("/usr/bin/pkexec") && connectFrom(box, "/run/dbus/system_bus_socket") !== "connected") {
      expect(box.run("/usr/bin/pkexec", ["/bin/true"]).output).toContain("must be setuid root");
    }
  });
});

describe.skipIf(!canBwrap)("the Linux wall: servers that run what they are sent", () => {
  const screen = ["/usr/bin/screen", "/bin/screen"].find(path => existsSync(path));
  it.skipIf(screen === undefined || !existsSync("/run/screen"))("sends nothing to a screen session of the person's, and its own screen works", async () => {
    // A session of the person's stand-in, in screen's own folder: what it is sent would run outside the wall.
    const name = `agenc-wall-test-${process.pid}-${randomBytes(4).toString("hex")}`;
    // screen's own folder, whatever this test's environment says.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "SCREENDIR"));
    expect(spawnSync(screen!, ["-dmS", name, "/bin/sh"], { env }).status).toBe(0);
    const box = wall();
    try {
      // The fake home's hidden folder is there to list only outside the wall.
      mkdirSync(join(box.home, ".ssh"), { recursive: true });
      const marker = join(box.project, "screen-ran");
      chmodSync(box.plan.configDir, 0o700);
      // With the launcher's SCREENDIR (its private folder), and with screen's own folder.
      const sent = box.run(screen!, ["-S", name, "-X", "stuff", `ls '${join(box.home, ".ssh")}' > '${marker}'\n`], { env: { SCREENDIR: box.plan.configDir } });
      expect(sent.status).not.toBe(0);
      expect(sent.output).toContain("No screen session found");
      const unset = box.run(screen!, ["-S", name, "-X", "stuff", `ls '${join(box.home, ".ssh")}' > '${marker}'\n`]);
      expect(unset.status).not.toBe(0);
      await new Promise(resolve => setTimeout(resolve, 1000));
      expect(existsSync(marker)).toBe(false);
      // Its own session starts and is listed, in its private folder (SCREENDIR, as the launcher sets it; 0700).
      const own = box.run("/bin/sh", ["-c", `${screen} -dmS own sleep 2 && sleep 0.3 && ${screen} -ls`], { env: { SCREENDIR: box.plan.configDir } });
      expect(own.stdout).toContain(".own");
      expect(own.stdout).not.toContain(name);
    } finally {
      spawnSync(screen!, ["-S", name, "-X", "quit"], { env });
    }
  });

  it("reaches no Grok Build leader of the person's, which would run a Grok chat's tools outside the wall", async () => {
    // A leader the person started (`[cli] use_leader` in Grok's config) takes its clients' work through this socket.
    const box = wall("grok");
    mkdirSync(join(box.home, ".grok"), { recursive: true });
    const leader = join(box.home, ".grok", "leader.sock");
    await listen(leader);
    expect(await connectHere(leader)).toBe("connected");
    expect(connectFrom(box, leader)).toBe("ECONNREFUSED");
    // The rest of its own folder stays its own.
    expect(box.run("/bin/sh", ["-c", `echo kept > '${join(box.home, ".grok", "own")}' && cat '${join(box.home, ".grok", "own")}'`]).stdout).toBe("kept\n");
  });

  const engines = ["/run/docker.sock", "/run/podman/podman.sock", "/var/snap/lxd/common/lxd/unix.socket", "/var/lib/lxd/unix.socket",
    "/var/lib/incus/unix.socket"].filter(isSocket);
  it.skipIf(engines.length === 0)("reaches no container engine, whose socket is root on this computer", async () => {
    const box = wall();
    let tried = 0;
    for (const socket of engines) {
      if (await connectHere(socket) !== "connected") continue;
      tried += 1;
      expect([socket, ["ENOENT", "ECONNREFUSED"].includes(connectFrom(box, socket))]).toEqual([socket, true]);
    }
    expect(tried).toBeGreaterThan(0);
  });
});

describe.skipIf(!canBwrap)("the Linux wall: what the person types", () => {
  it("reaches no terminal of the person's, whose keys it could read, and keeps a terminal of its own", async () => {
    // A terminal of the person's stand-in: a pty opened here, outside the wall, owned by this user as theirs are.
    const holder = spawn("python3", ["-I", "-c", "import os, pty, sys, time; m, s = pty.openpty(); print(os.ttyname(s), flush=True); time.sleep(30)"],
      { stdio: ["ignore", "pipe", "ignore"] });
    try {
      const tty = await new Promise<string>(resolve => holder.stdout.once("data", data => resolve(String(data).trim())));
      expect(tty).toMatch(/^\/dev\/pts\/\d+$/);
      const box = wall();
      const probe = box.run("/bin/sh", ["-c", `if [ -e ${tty} ]; then (exec 3<>${tty}) 2>/dev/null && echo opened || echo refused; else echo absent; fi`]);
      expect(probe.stdout.trim()).toBe("absent");
      // Its own terminals still work (script, screen and tmux need them).
      const own = box.run("/usr/bin/python3", ["-I", "-c", "import os, pty; m, s = pty.openpty(); print(os.ttyname(s))"]);
      expect(own.stdout.trim()).toMatch(/^\/dev\/pts\/\d+$/);
    } finally {
      holder.kill("SIGKILL");
    }
  });

  it("shares no memory with the person's programs, and still hands it the GPU and KVM", () => {
    const box = wall();
    // POSIX shared memory (/dev/shm) and a System V segment made outside.
    const shm = join("/dev/shm", `agenc-wall-test-${process.pid}-${randomBytes(4).toString("hex")}`);
    writeFileSync(shm, "OTHER-PROGRAM");
    const segment = spawnSync("ipcmk", ["-M", "4096"], { encoding: "utf8" }).stdout.match(/(\d+)\s*$/)?.[1];
    try {
      expect(box.run("/bin/sh", ["-c", `cat ${shm} 2>/dev/null || echo hidden`]).stdout.trim()).toBe("hidden");
      if (segment !== undefined) expect(box.run("/usr/bin/ipcs", ["-m"]).stdout).not.toMatch(new RegExp(`\\b${segment}\\b`));
      // Its own shared memory works.
      expect(box.run("/usr/bin/python3", ["-I", "-c", "from multiprocessing import shared_memory as s; m = s.SharedMemory(create=True, size=8); m.buf[0] = 7; print(m.buf[0]); m.close(); m.unlink()"]).stdout.trim()).toBe("7");
      for (const device of ["/dev/dri", "/dev/kvm", "/dev/nvidiactl"].filter(path => existsSync(path))) {
        expect([device, box.run("/bin/sh", ["-c", `test -e ${device} && echo present`]).stdout.trim()]).toEqual([device, "present"]);
      }
      // Not its sound devices, cameras or input devices.
      expect(box.run("/bin/sh", ["-c", "ls /dev/snd /dev/input /dev/video0 2>&1 | grep -c 'No such file'"]).stdout.trim()).toBe("3");
    } finally {
      rmSync(shm, { force: true });
      if (segment !== undefined) spawnSync("ipcrm", ["-m", segment]);
    }
  });

  it("reaches no input method bus of the person's, which hands every key typed to the input method it is told to use", async () => {
    const box = wall();
    // IBus's own layout: its bus in ~/.cache/ibus, a file naming it in ~/.config/ibus/bus.
    mkdirSync(join(box.home, ".cache", "ibus"), { recursive: true });
    mkdirSync(join(box.home, ".config", "ibus", "bus"), { recursive: true });
    const bus = join(box.home, ".cache", "ibus", "dbus-agencwalltest");
    writeFileSync(join(box.home, ".config", "ibus", "bus", "machine-unix-wayland-0"), `IBUS_ADDRESS=unix:path=${bus}\n`);
    await listen(bus);
    expect(await connectHere(bus)).toBe("connected");
    expect(connectFrom(box, bus)).toBe("ENOENT");
    expect(box.run("/bin/sh", ["-c", `cat '${join(box.home, ".config", "ibus", "bus")}'/* 2>/dev/null || echo unreadable`]).stdout.trim()).toBe("unreadable");
  });

  it("reaches it either where the person's XDG folders move it", async () => {
    const root = temp();
    const cache = join(root, "xdg-cache"); const config = join(root, "xdg-config");
    expect(movedInputMethodPaths({ XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: config, HOME: "/h" })).toEqual([join(cache, "ibus"), join(config, "ibus")]);
    expect(movedInputMethodPaths({ XDG_CACHE_HOME: "relative/cache" })).toEqual([]);
    // As Desktop passes them on (extraDenied).
    const box = wall();
    mkdirSync(join(cache, "ibus"), { recursive: true });
    const bus = join(cache, "ibus", "dbus-agencwalltest");
    await listen(bus);
    const plan = { ...box.plan, extraDenied: movedInputMethodPaths({ XDG_CACHE_HOME: cache, XDG_CONFIG_HOME: config }) };
    const walled = bubblewrapCommand(plan, { file: process.execPath, args: ["-e",
      'require("net").createConnection(process.argv[1]).on("connect", () => { console.log("connected"); process.exit(0); }).on("error", e => console.log(e.code));', bus] });
    expect(spawnSync(walled.file, walled.args, { cwd: box.project, encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: box.home } }).stdout.trim()).toBe("ENOENT");
  });
});

describe.skipIf(!canBwrap)("the Linux wall: other ssh agents and git's credential cache", () => {
  it("reaches neither a password manager's ssh agent nor git's credential cache in the home folder", async () => {
    const box = wall();
    const sockets = [join(box.home, ".1password", "agent.sock"), join(box.home, ".bitwarden-ssh-agent.sock"),
      join(box.home, ".cache", "git", "credential", "socket"), join(box.home, ".git-credential-cache", "socket")];
    for (const socket of sockets) {
      mkdirSync(join(socket, ".."), { recursive: true });
      await listen(socket);
      expect(await connectHere(socket)).toBe("connected");
    }
    for (const socket of sockets) expect([socket, connectFrom(box, socket) === "connected"]).toEqual([socket, false]);
  });
});

describe.skipIf(!canBwrap)("the Linux wall: a project folder that holds private folders", () => {
  it.each(["codex", "claude-code"] as const)("keeps them covered in %s's wall when the home folder is the project, and the rest writable", harness => {
    const box = wall(harness, { homeAsProject: true });
    for (const dir of [".ssh", ".cache/ibus", ".config/agenc-keys"]) mkdirSync(join(box.home, dir), { recursive: true });
    writeFileSync(join(box.home, ".ssh", "id_fixture"), "SSH-FIXTURE");
    writeFileSync(join(box.home, ".config", "agenc-keys", "deepseek.env"), "KEY-FIXTURE");
    const run = box.run("/bin/sh", ["-c", "cat .ssh/id_fixture .config/agenc-keys/deepseek.env 2>/dev/null; ls -A .cache/ibus | wc -l; echo made > made.txt && cat made.txt"]);
    expect(run.stdout).not.toContain("FIXTURE");
    expect(run.stdout.trim().split("\n")).toEqual(["0", "made"]);
  });
});
