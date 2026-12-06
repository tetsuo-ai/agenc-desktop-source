/**
 * Starts an outside agent's CLI so it cannot read what is not its own: the
 * wallet's files and socket, Desktop's user data, Core's home (~/.agenc),
 * ~/.ssh and the usual credential stores, the other harness's login, the
 * desktop keyring, and other processes. It keeps the network, the project
 * folder, the person's other files and its own config folder.
 *
 * Linux: bubblewrap. The whole file system is bound as it is, then every
 * denied folder is covered with an empty tmpfs and every denied file with
 * /dev/null. /tmp and the runtime folder (/run/user/<uid>, where the D-Bus
 * session bus and so the keyring live) are fresh and empty; only Desktop's
 * private socket folder and this launch's private config folder are bound
 * back in. A new PID namespace hides every other process (and with it their
 * environment and open files). A launch without a terminal tab also starts
 * a session of its own, so kill 0 inside cannot reach Desktop's process group.
 *
 * macOS: a sandbox-exec profile that allows everything but reading or
 * writing the denied paths, connecting to the wallet's socket, signalling
 * any process other than the agent and the processes it started (signal 0,
 * which delivers nothing, still answers whether a process is there), and
 * opening a window or a dialog: nothing in it can catch what the person types.
 *
 * The network namespace is shared, so on Linux a Landlock scope keeps the
 * program off every abstract Unix socket another program made (an X server's
 * among them), where the kernel has one (Linux 6.12 and later).
 *
 * What it does not do: on an older Linux, abstract Unix
 * sockets are not filtered; on macOS other
 * processes stay visible (though not signalled), and for Claude Code, Codex
 * and Antigravity CLI, which keep their logins there, the login Keychain stays
 * readable, so a keychain prompt (drawn by the system, not by the agent) can
 * still be raised from their chats. Every other agent gets no keychain at all.
 */

import {windowsLauncher} from "./windowsHarness.js";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AGENT_OWN_VARIABLES, AGENT_PREFIXES, AGENT_SESSION_PREFIXES, AGENT_SESSION_VARIABLES, PROVIDER_VARIABLES } from "./agentEnvironmentNames.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";

/** Folders and files under the home folder that no outside agent reads. */
export const DENIED_HOME_PATHS: readonly string[] = [
  ".ssh", ".agenc", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config/gcloud", ".config/gh", ".config/hub",
  ".netrc", ".git-credentials", ".npmrc", ".pypirc", ".local/share/keyrings", ".password-store", ".pki",
  ".mozilla", ".config/google-chrome", ".config/chromium", ".config/BraveSoftware", ".config/solana",
  ".Xauthority",
  // The person's screen sessions where SCREENDIR puts them in the home folder (the default is /run/screen, covered too).
  ".screen",
  // The person's input method bus (IBus) and the file naming it: a client can install an input method of its own and
  // receive what the person types in every app. On 2026-11-20 a walled `ibus engine` read the one in use.
  ".cache/ibus", ".config/ibus",
  // Other ssh agents of the person's (1Password's asks them to approve on their screen; Bitwarden's), and git's
  // credential cache, which hands any program of theirs the passwords it holds.
  ".1password", ".bitwarden-ssh-agent.sock", ".cache/git/credential", ".git-credential-cache",
  // Where AgenC's own tools keep the person's provider keys (one env file per provider, owner-only).
  ".config/agenc-keys",
  // ~/Library/Keychains only for an agent that keeps no sign-in there (KEYCHAIN_PATHS): Claude Code keeps its login in
  // the macOS login Keychain, and a file rule there turns it into "Not logged in" (measured 2026-11-17).
];

/**
 * The keychain files, denied to every agent whose sign-in does not live there (HarnessSpec.keychain). With them
 * readable, any program in the wall can ask for another app's item, and macOS then shows a prompt for the login
 * password that the wall cannot stop: securityd raises it, not the program (measured on macOS 27.2).
 */
export const KEYCHAIN_PATHS = { home: "Library/Keychains", system: "/Library/Keychains" } as const;

/**
 * Hermes Agent's chat home that Desktop keeps (privateHermes.ts): the agent reads, writes and reaches sockets in it,
 * and of its own folders under the person's home it only reads what it runs from, writing just the lock and lease
 * files it takes there. Everything else of those folders is denied to it as to every other agent.
 */
export interface PrivateHomeRules {
  readonly home: string;
  /** Its runtime folder (XDG_RUNTIME_DIR): where its gateway's control socket goes when the home's path is too long. */
  readonly runtime: string;
  /** Folders it runs from (its code, its Python, its dependencies): read only. */
  readonly installRead: readonly string[];
  /** Regular expressions of the files it locks in there: read and written. */
  readonly installLocks: readonly string[];
}

/** Where Desktop keeps its Hermes Agent homes: beside its user data, never inside it, and denied to every other agent. */
export function desktopHermesRoot(userDataPath: string): string {
  return `${userDataPath}-hermes`;
}

/**
 * Where those homes' gateways put their control sockets, denied to every other agent too. A socket's path holds at
 * most 104 bytes on macOS, and a home's is longer, so Hermes binds it under XDG_RUNTIME_DIR and leaves a pointer in the
 * home (hermes-agent gateway/control_socket.py); without one of Desktop's own it would be the shared temporary folder,
 * which every other agent's wall reaches.
 */
export function desktopHermesRuntimeRoot(uid: number): string {
  return `/private/tmp/agenc-hermes-${uid}`;
}

export interface ConfinementPlan {
  readonly harness: HarnessId;
  readonly home: string;
  readonly cwd: string;
  /** Desktop's user data folder (the wallet store lives inside it). */
  readonly userDataPath: string;
  /** Desktop's private control socket folder: the bridge needs it. */
  readonly controlSocketDir?: string;
  /** The folder holding the wallet's socket. */
  readonly walletSocketDir: string;
  /** This launch's private config folder. */
  readonly configDir: string;
  /** Any other path to deny (e.g. Electron's dev profile). */
  readonly extraDenied?: readonly string[];
  /** The person's temporary folder ($TMPDIR on macOS), where a write-limited CLI may still write. Default: the system's. */
  readonly tempDir?: string;
  /** This run's wall when it differs from the harness's own: "project" for a run that asks no one (Claude Code's bypass). */
  readonly writes?: "everywhere" | "project";
  /** Hermes Agent run from a home of Desktop's own instead of the person's folders (macOS). */
  readonly privateHome?: PrivateHomeRules;
  readonly uid: number;
}

/** Whether this run's writes stay in the project, its own folders and the temporary folders. */
function projectOnlyWrites(plan: Pick<ConfinementPlan, "harness" | "writes">): boolean {
  return (plan.writes ?? HARNESSES[plan.harness].writes) === "project";
}

/**
 * The folders a project-only wall leaves writable for this harness: its own under the home folder, then those it also
 * writes; a run from a home of Desktop's own writes that home instead.
 */
function ownWritableFolders(plan: Pick<ConfinementPlan, "harness" | "home" | "privateHome">): string[] {
  if (plan.privateHome !== undefined) return [plan.privateHome.home, plan.privateHome.runtime];
  const spec = HARNESSES[plan.harness];
  return [...spec.ownHome, ...(spec.projectWallWrites?.folders ?? [])].map(own => join(plan.home, own));
}

/**
 * The path with every link resolved, so a rule names the file the kernel sees. macOS's sandbox matches canonical
 * paths only (/var and /tmp are links into /private, and $TMPDIR, where the wallet's socket lives, is under /var),
 * and a link must not let a project or a read slip past a denied folder. A path that does not exist yet keeps its
 * missing tail under its nearest existing folder.
 */
export function canonicalPath(path: string, realpath: (path: string) => string = realpathSync): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let head = absolute;
  for (;;) {
    try {
      return join(realpath(head), ...[...tail].reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return absolute;
      tail.push(basename(head));
      head = parent;
    }
  }
}

/**
 * Where Core's daemon puts its socket when the one in its home would be too long for a socket path (a long
 * AGENC_HOME): `/tmp/agenc-<uid>`, as agenc-sdk's local-endpoint.mjs names it. The daemon takes any program of the
 * same user that connects there, so no outside agent may.
 */
export function coreDaemonFallbackDir(uid: number): string {
  return `/tmp/agenc-${uid}`;
}

/** The person's tmux servers' sockets (tmux's default folder, `/tmp/tmux-<uid>`, without TMUX_TMPDIR). */
export function personTmuxDir(uid: number): string {
  return `/tmp/tmux-${uid}`;
}

/**
 * The person's IBus folders where XDG_CACHE_HOME and XDG_CONFIG_HOME move them out of ~/.cache and ~/.config (which
 * DENIED_HOME_PATHS covers): IBus keeps its bus in $XDG_CACHE_HOME/ibus and the file naming it in $XDG_CONFIG_HOME/ibus.
 */
export function movedInputMethodPaths(env: NodeJS.ProcessEnv): string[] {
  return [env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME].filter((dir): dir is string => typeof dir === "string" && isAbsolute(dir))
    .map(dir => join(dir, "ibus"));
}

/**
 * Where a wallet service that was not started by Desktop keeps its sockets when its own folder is too deep
 * (agenc-wallet's `defaultSocketPath` and `fallbackSocketDir`): the wallet's own socket and, for a private job, the
 * per-run exchange socket with its token file. Desktop's own wallet keeps both in `walletSocketDir`.
 */
export function standaloneWalletSocketDir(tempDir: string, uid: number): string {
  return join(tempDir, `agenc-wallet-${uid}`);
}

/**
 * Every path this launch must not read: absolute, links resolved, de-duplicated. Desktop's Hermes Agent homes are
 * among them for every agent; a run from one of them gets its own home back (PrivateHomeRules), never the others.
 */
export function deniedPaths(plan: Pick<ConfinementPlan, "harness" | "home" | "userDataPath" | "walletSocketDir" | "extraDenied" | "tempDir">
  & { readonly uid?: number; readonly privateHome?: PrivateHomeRules | undefined }): string[] {
  const otherHarnesses = (Object.keys(HARNESSES) as HarnessId[]).filter(id => id !== plan.harness)
    .flatMap(id => HARNESSES[id].ownHome)
    // A folder both CLIs would share is never denied to its owner.
    .filter(path => !HARNESSES[plan.harness].ownHome.includes(path));
  // Run from a home of Desktop's own, its folders under the person's home are the person's, denied like any other's.
  const own = plan.privateHome !== undefined ? HARNESSES[plan.harness].ownHome : [];
  const keychain = HARNESSES[plan.harness].keychain === true ? [] : [join(plan.home, KEYCHAIN_PATHS.home), KEYCHAIN_PATHS.system];
  const all = [
    ...DENIED_HOME_PATHS.map(path => join(plan.home, path)),
    ...keychain,
    ...[...otherHarnesses, ...own].map(path => join(plan.home, path)),
    plan.userDataPath,
    desktopHermesRoot(plan.userDataPath),
    desktopHermesRuntimeRoot(plan.uid ?? process.getuid?.() ?? 0),
    plan.walletSocketDir,
    standaloneWalletSocketDir(plan.tempDir ?? tmpdir(), plan.uid ?? process.getuid?.() ?? 0),
    coreDaemonFallbackDir(plan.uid ?? process.getuid?.() ?? 0),
    ...(plan.extraDenied ?? []),
  ].map(path => canonicalPath(path));
  return [...new Set(all)].sort();
}

function inside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** The project folder may not be, or be inside, a denied place. */
export function assertProjectAllowed(plan: ConfinementPlan): void {
  const cwd = canonicalPath(plan.cwd);
  for (const denied of deniedPaths(plan)) {
    if (inside(cwd, denied)) throw new Error("This folder holds private files, so an outside agent cannot be started in it.");
  }
  // On Linux the project is bound into the wall as it is: one that holds /tmp or the runtime folder would bring back
  // what the wall replaced with empty ones (the X server's socket, the session bus, the person's tmux and ssh agent).
  for (const fresh of ["/tmp", `/run/user/${plan.uid}`]) {
    if (inside(canonicalPath(fresh), cwd)) throw new Error("This folder holds the computer's temporary files, so an outside agent cannot be started in it.");
  }
}

export interface ConfinedCommand {
  readonly file: string;
  readonly args: readonly string[];
  /** Variables the confined program must not inherit. */
  readonly unset: readonly string[];
  /** A sandbox profile to write into the private config folder (macOS), by name. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly content: string }>;
}

/**
 * Variables dropped from an outside agent's environment on every platform: the person's buses and agent sockets, and
 * where to reach their display server, session manager, input method and accessibility bus (each a way to show a
 * window or read what the person types). Without DISPLAY a program knows it has no screen (a plot is saved, ssh asks
 * no askpass dialog), and on a Linux without Landlock scopes it does not find the X server by itself. XDG_RUNTIME_DIR
 * stays: in the wall it names the agent's own empty folder.
 */
export const DROPPED_ENV = [
  "DBUS_SESSION_BUS_ADDRESS", "SSH_AUTH_SOCK", "GPG_AGENT_INFO", "GNOME_KEYRING_CONTROL",
  "ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE",
  "DISPLAY", "WAYLAND_DISPLAY", "WAYLAND_SOCKET", "XAUTHORITY", "GNOME_SETUP_DISPLAY", "SESSION_MANAGER",
  "IBUS_ADDRESS", "AT_SPI_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS",
] as const;

const SESSION_VARIABLES = new Set(AGENT_SESSION_VARIABLES);
const PROVIDER_VARIABLE_SET = new Set(PROVIDER_VARIABLES);

/**
 * What an agent sets in every process it starts (agentEnvironmentNames.ts): one of these in Desktop's own
 * environment says Desktop runs inside that agent's session, so that agent's variables there are the session's.
 */
const SESSION_MARKERS: Readonly<Record<string, readonly string[]>> = {
  "claude-code": ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT"],
  codex: ["CODEX_THREAD_ID", "CODEX_SESSION_ID", "CODEX_SANDBOX"],
  grok: ["GROK_SESSION_ID"],
  opencode: ["OPENCODE_SESSION_ID", "OPENCODE"],
  hermes: ["HERMES_SESSION_ID", "HERMES_AGENT"],
  pi: ["PI_SESSION_ID", "PI_CODING_AGENT"],
  antigravity: ["ANTIGRAVITY_CONVERSATION_ID"],
  gemini: ["GEMINI_CLI"],
};

/**
 * What an outside agent inherits from Desktop's environment. Desktop's own variables never go (AGENC_*: they can
 * hold a Solana connection's key), nor the agent sockets. Desktop may itself run inside another agent's session (a
 * developer's `npm run dev` in a Claude Code chat passes that session's messaging socket and token) or with a model
 * provider key for Core (an env-key provider), and neither may reach an agent: no other agent session's markers,
 * ids, sockets or tokens, no variable under another agent's prefix, no provider credential or endpoint unless this
 * agent's own docs name it (agentEnvironmentNames.ts), and nothing of an agent whose session Desktop runs in. The
 * ordinary variables stay, and so does what the agent's docs say it reads for its own sign-in and configuration.
 */
export function outsideAgentEnv(base: NodeJS.ProcessEnv, harness: HarnessId): Record<string, string> {
  // Inside another agent's session that agent's sign-in and settings are the session's too (its proxy, its key).
  const hosts = Object.entries(SESSION_MARKERS).filter(([, markers]) => markers.some(marker => base[marker] !== undefined)).map(([id]) => id);
  const sessions = new Set(hosts.flatMap(id => AGENT_OWN_VARIABLES[id] ?? []));
  const own = new Set((AGENT_OWN_VARIABLES[harness] ?? []).filter(name => !sessions.has(name)));
  const ownPrefixes = AGENT_PREFIXES[harness] ?? [];
  const otherPrefixes = Object.entries(AGENT_PREFIXES).filter(([id]) => id !== harness).flatMap(([, prefixes]) => prefixes);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (key.startsWith("AGENC_") || key.startsWith("ELECTRON_") || key.startsWith("VITE_")) continue;
    if ((DROPPED_ENV as readonly string[]).includes(key)) continue;
    if (SESSION_VARIABLES.has(key) || sessions.has(key) || AGENT_SESSION_PREFIXES.some(prefix => key.startsWith(prefix))) continue;
    if (!own.has(key)) {
      if (PROVIDER_VARIABLE_SET.has(key)) continue;
      // Under its own prefix only what its docs name: anything else there is a session's, not the person's.
      if (ownPrefixes.some(prefix => key.startsWith(prefix)) || otherPrefixes.some(prefix => key.startsWith(prefix))) continue;
    }
    env[key] = value;
  }
  return env;
}

/**
 * macOS: the Mach services through which a program shows a window or a dialog that takes typing. Its own windows,
 * dialogs and key events need the window server (osascript's display dialog, NSAlert, an event tap); the system
 * draws an alert for it, password field included, through UNCUserNotification (CFUserNotification) without any
 * window server connection of its own; Touch ID and password sheets come from CoreAuthentication. Measured on macOS
 * 27.2: with these out of reach each of them fails at once and nothing appears on the screen.
 */
export const MACOS_DIALOG_SERVICES = [
  "com.apple.windowserver.active", "com.apple.windowserver",
  "com.apple.UNCUserNotification", "com.apple.UNCUserNotificationAgent",
  "com.apple.CoreAuthentication.agent", "com.apple.CoreAuthentication.agent.libxpc",
  "com.apple.CoreAuthentication.daemon", "com.apple.CoreAuthentication.daemon.libxpc",
] as const;

/**
 * Linux: what runs inside bubblewrap just before the program, so that nothing in the wall can connect to an abstract
 * Unix socket a program outside it made: Landlock's LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET (ABI 6, Linux 6.12), applied
 * with landlock_create_ruleset (444) and landlock_restrict_self (446), numbered alike on every architecture since
 * Linux 5.1. bubblewrap already set no-new-privileges, which Landlock needs. The wall shares the network namespace, so
 * an X server's abstract socket (@/tmp/.X11-unix/X0) stays in reach though /tmp is empty: on 2026-11-20 (Ubuntu
 * 26.04) a walled zenity showed a password dialog on an X server that admits the person's user without a cookie, as an
 * X11 session's does. A socket the agent makes itself (its own X server for GUI tests) stays usable. The step fails
 * closed: if the scope cannot be applied the agent does not start. Python 3 in isolated mode first (no variable of the
 * person's changes what it runs; it puts back what Python itself changes, the ignored SIGPIPE and SIGXFSZ and a C
 * locale's LC_CTYPE, before the program starts), Perl otherwise (always there on Debian and Ubuntu), both at fixed
 * system paths, never from PATH.
 */
export const ABSTRACT_SOCKET_SCOPE = {
  perl: {
    file: "/usr/bin/perl",
    check: ["-e", "print syscall(444, 0, 0, 1)"],
    args: ["-e", "my $attr = pack('QQQ', 0, 0, 1); my $fd = syscall(444, $attr, length $attr, 0); " +
      "$fd >= 0 && syscall(446, $fd, 0) == 0 or die \"AgenC Desktop could not wall this agent off other programs' sockets: $!\\n\"; " +
      "exec { $ARGV[0] } @ARGV or die \"$ARGV[0]: $!\\n\"", "--"],
  },
  python: {
    file: "/usr/bin/python3",
    check: ["-I", "-c", "import ctypes; c = ctypes.CDLL(None); c.syscall.restype = ctypes.c_long; L = ctypes.c_long; " +
      "print(c.syscall(L(444), None, L(0), L(1)))"],
    args: ["-I", "-c", "import ctypes, os, signal, struct, sys\nc = ctypes.CDLL(None, use_errno=True); c.syscall.restype = ctypes.c_long; L = ctypes.c_long\n" +
      "a = struct.pack('QQQ', 0, 0, 1); fd = c.syscall(L(444), a, L(len(a)), L(0))\n" +
      "if fd < 0 or c.syscall(L(446), L(fd), L(0)) != 0:\n" +
      "    sys.exit(\"AgenC Desktop could not wall this agent off other programs' sockets: \" + os.strerror(ctypes.get_errno()))\n" +
      // Python ignores these two itself, and an ignored signal stays ignored in the program it starts.
      "signal.signal(signal.SIGPIPE, signal.SIG_DFL); signal.signal(signal.SIGXFSZ, signal.SIG_DFL)\n" +
      // In a C or POSIX locale Python sets LC_CTYPE=C.UTF-8 for itself (PEP 538): not the agent's.
      "e = os.environ\n" +
      "if e.get('LC_CTYPE') in ('C.UTF-8', 'C.utf8', 'UTF-8') and not e.get('LC_ALL') and e.get('LANG', 'C') in ('', 'C', 'POSIX'): del e['LC_CTYPE']\n" +
      "os.execv(sys.argv[1], sys.argv[1:])"],
  },
} as const;

/** What `abstractSocketScope` runs before the program: an interpreter and its arguments. */
export interface ScopeStep { readonly file: string; readonly args: readonly string[] }

let checkedScope: { readonly step: ScopeStep | null } | null = null;

/**
 * The step that applies the abstract socket scope on this computer, or null where the kernel has no Landlock scopes
 * (before Linux 6.12, or Landlock turned off) or neither interpreter exists. Checked once per run of the app.
 */
export function abstractSocketScope(): ScopeStep | null {
  checkedScope ??= { step: findScopeStep() };
  return checkedScope.step;
}

/** The first interpreter (Python, then Perl) that reports a Landlock ABI with scopes (6 or later). `run` returns its output, or null. */
export function findScopeStep(run: (file: string, args: readonly string[]) => string | null = (file, args) => {
  if (!existsSync(file)) return null;
  const result = spawnSync(file, [...args], { encoding: "utf8", timeout: 5000, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } });
  return result.status === 0 ? result.stdout : null;
}): ScopeStep | null {
  for (const runner of [ABSTRACT_SOCKET_SCOPE.python, ABSTRACT_SOCKET_SCOPE.perl]) {
    const abi = Number((run(runner.file, runner.check) ?? "").trim());
    if (Number.isInteger(abi) && abi >= 6) return { file: runner.file, args: runner.args };
  }
  return null;
}

function existingKind(path: string): "dir" | "file" | null {
  try {
    const stat = statSync(path);
    return stat.isDirectory() ? "dir" : "file";
  } catch { return null; }
}

/**
 * Linux: what in /run stays out of the wall, by name. Through the system bus (every service that asks polkit), snapd
 * and libvirt a walled program could have the person's desktop ask for their password: on 2026-11-20 (Ubuntu 26.04)
 * polkit answered a walled process "challenge", a GNOME password dialog for a caller that allows one, for managing
 * services and installing packages, and let it power the computer off without asking. polkit's helper checks the
 * person's password for whoever connects, sshd's local socket starts a login outside the wall, the container engines'
 * sockets are root on this computer (`docker run -v /:/host` reads every file; a walled `docker version` answered),
 * and a screen session runs what it is sent outside the wall (/run/screen, /run/screens on openSUSE and Arch).
 */
export const LINUX_RUN_DENIED = ["dbus", "polkit", "snapd.socket", "snapd-snap.socket", "libvirt", "ssh-unix-local",
  "docker.sock", "docker", "podman", "containerd", "incus", "screen", "screens"] as const;

/** Linux: folders under /var that hold a container engine's socket (LXD, Incus): covered whole. */
export const LINUX_VAR_RUNNERS = ["/var/snap/lxd/common/lxd", "/var/lib/lxd", "/var/lib/incus"] as const;

/** One entry of the host's /run: what the wall's own /run gets back. */
export interface RunEntry { readonly name: string; readonly kind: "dir" | "file" | "symlink"; readonly target?: string }

function hostRun(): RunEntry[] {
  try {
    return readdirSync("/run", { withFileTypes: true }).map(entry => entry.isSymbolicLink()
      ? { name: entry.name, kind: "symlink" as const, target: readlinkSync(join("/run", entry.name)) }
      : { name: entry.name, kind: entry.isDirectory() ? "dir" as const : "file" as const });
  } catch { return []; }
}

/**
 * Linux: what stays of /run/systemd, where systemd keeps its control sockets (its private one and its varlink services,
 * some of which ask polkit, io.systemd.AskPassword among them): the journal, the resolver (/etc/resolv.conf points into
 * it), user records, login records and the empty folder that says systemd runs this computer.
 */
export const SYSTEMD_RUN_KEPT = ["journal", "resolve", "userdb", "sessions", "seats", "users", "system"] as const;

/**
 * Linux: the devices a walled program still gets in its own /dev, which otherwise holds only null, zero, random, its own
 * terminals and its own shared memory: the GPU (/dev/dri, NVIDIA's, AMD's compute device), KVM, and USB serial
 * adapters. The person's terminals are not there: with the host's /dev a walled program could open /dev/pts/N, a
 * terminal of theirs (owned by them), and read what they type into it, a sudo password among it (2026-11-20).
 * Neither are their sound devices (the microphone), cameras or input devices.
 */
export const PASSED_DEVICES = /^(?:dri|nvidia(?:\d+|ctl|-modeset|-uvm|-uvm-tools|-caps)|kfd|kvm|ttyUSB\d+|ttyACM\d+)$/;

function hostDevices(): string[] {
  try { return readdirSync("/dev"); } catch { return []; }
}

/**
 * bubblewrap arguments that run `program` confined (Linux). `terminal`: the program runs in a terminal tab, whose
 * terminal must stay its controlling one (Ctrl-C, resizes); every other launch gets a session of its own.
 */
export function bubblewrapCommand(plan: ConfinementPlan, program: { file: string; args: readonly string[] },
  options: { bwrap?: string; exists?: (path: string) => "dir" | "file" | null; terminal?: boolean;
    /** The abstract socket scope's step; default: this computer's (`abstractSocketScope`). */
    scope?: ScopeStep | null;
    /** The names in the host's /dev; default: read it. */
    devices?: () => readonly string[];
    /** The host's /run; default: read it. */
    runEntries?: () => readonly RunEntry[] } = {}): ConfinedCommand {
  // Hermes Agent's own homes run on macOS only (privateHermes.ts says so before any launch).
  if (plan.privateHome !== undefined) throw new Error("Hermes Agent runs in Desktop on macOS for now.");
  const kind = options.exists ?? existingKind;
  const projectOnly = projectOnlyWrites(plan);
  const args: string[] = [
    "--die-with-parent",
    "--unshare-pid",
    // Its own System V shared memory and message queues: none of another program's.
    "--unshare-ipc",
    // Read-only everywhere for a CLI whose own sandbox cannot run in here.
    projectOnly ? "--ro-bind" : "--bind", "/", "/",
    // A /dev of its own (its own terminals, its own /dev/shm), with only the devices ordinary work needs.
    "--dev", "/dev",
    // "-try": what is read here may be gone by the time bubblewrap mounts it, and then it is simply left out.
    ...(options.devices ?? hostDevices)().filter(name => PASSED_DEVICES.test(name)).sort()
      .flatMap(name => ["--dev-bind-try", `/dev/${name}`, `/dev/${name}`]),
    "--proc", "/proc",
    // Fresh /tmp: no wallet socket, no other Desktop or Core sockets, no other temp files.
    "--tmpfs", "/tmp",
    // A /run of its own: the host's entries as they were at the start, but no system service that would ask the person
    // for their password, check it, start a login or run what it is sent (LINUX_RUN_DENIED), and of systemd's own folder
    // only what ordinary programs read. A socket made again later, or made after the start, is not in it.
    "--tmpfs", "/run",
    ...(options.runEntries ?? hostRun)().filter(entry => !(LINUX_RUN_DENIED as readonly string[]).includes(entry.name))
      .sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
        const path = `/run/${entry.name}`;
        // "-try": an entry read here (a lock or pid file) may be gone by the time bubblewrap binds it.
        if (entry.name === "systemd") {
          return SYSTEMD_RUN_KEPT.filter(kept => kind(`${path}/${kept}`) === "dir").flatMap(kept => ["--ro-bind-try", `${path}/${kept}`, `${path}/${kept}`]);
        }
        if (entry.kind === "symlink") return entry.target === undefined ? [] : ["--symlink", entry.target, path];
        return [projectOnly ? "--ro-bind-try" : "--bind-try", path, path];
      }),
    // Fresh runtime folder: no D-Bus session bus (the keyring), no other sockets.
    "--tmpfs", `/run/user/${plan.uid}`,
  ];
  // The project and, in a read-only wall, the CLI's own folders writable: before every cover below, so that a private
  // folder inside the project (the home folder as a project holds ~/.ssh) stays covered. A project in /tmp is bound
  // back into the fresh one.
  if (projectOnly || plan.cwd === "/tmp" || plan.cwd.startsWith(`/tmp${sep}`)) args.push("--bind", plan.cwd, plan.cwd);
  if (projectOnly) {
    // Only what exists can be bound: a file a CLI saves through new siblings (Claude Code's config) stays as it is.
    for (const path of ownWritableFolders(plan)) {
      if (kind(path) !== null) args.push("--bind", path, path);
    }
  }
  // Only paths that exist are covered: with / bound writable, bubblewrap
  // would create a missing mount point in the person's real home folder.
  const cover = (path: string) => {
    const what = kind(path);
    if (what === "dir") args.push("--tmpfs", path);
    else if (what === "file") args.push("--ro-bind", "/dev/null", path);
  };
  // No container engine (root on this computer), wherever it keeps its socket under /var.
  for (const path of LINUX_VAR_RUNNERS) cover(path);
  for (const path of deniedPaths(plan)) {
    if (path === "/tmp" || path.startsWith(`/tmp${sep}`)) continue; // already empty
    cover(path);
  }
  // Bound back in after the fresh /tmp: only what this launch needs.
  if (plan.controlSocketDir) args.push("--bind", plan.controlSocketDir, plan.controlSocketDir);
  args.push("--bind", plan.configDir, plan.configDir);
  // An agent's socket to a daemon of its own that runs outside the wall: covered last, over its own folder's bind.
  for (const socket of [...HARNESSES[plan.harness].outsideSockets ?? [], ...HARNESSES[plan.harness].sharedSockets ?? []]) {
    const path = join(plan.home, socket);
    if (kind(path) !== null) args.push("--ro-bind", "/dev/null", path);
  }
  // Started with pipes, the program would stay in Desktop's process group, and kill 0 inside reaches every process of
  // that group, PID namespace or not (measured on Ubuntu with bubblewrap 0.11.1). A session of its own also takes
  // away the terminal Desktop was started from, so nothing can be typed into it.
  if (options.terminal !== true) args.push("--new-session");
  args.push("--chdir", plan.cwd);
  for (const name of DROPPED_ENV) args.push("--unsetenv", name);
  // Off every abstract Unix socket a program outside made (an X server's): applied inside, just before the program.
  const scope = options.scope === undefined ? abstractSocketScope() : options.scope;
  args.push("--", ...(scope === null ? [] : [scope.file, ...scope.args]), program.file, ...program.args);
  return { file: options.bwrap ?? "/usr/bin/bwrap", args, unset: [...DROPPED_ENV], files: [] };
}

/** An SBPL string literal. */
function sbpl(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * An agent whose sign-in lives in the login Keychain (Claude Code, Codex, Antigravity CLI) saves a renewed sign-in there:
 * /usr/bin/security writes the keychain file in ~/Library/Keychains. Under the project-only wall (Bypass permissions) that
 * write was refused, so the agent's chat failed with "Failed to refresh OAuth token: can't save to the Keychain" once its
 * sign-in needed renewing (0.1.17). Its keychain files stay writable for it, as they are outside Desktop.
 */
function keychainWrites(plan: Pick<ConfinementPlan, "harness" | "home">): string {
  return HARNESSES[plan.harness].keychain === true ? ` (subpath ${sbpl(canonicalPath(join(plan.home, KEYCHAIN_PATHS.home)))})` : "";
}

/** A sandbox-exec profile and command that run `program` confined (macOS). */
export function seatbeltCommand(plan: ConfinementPlan, program: { file: string; args: readonly string[] },
  profilePath: string): ConfinedCommand {
  const denied = deniedPaths(plan);
  const projectOnly = projectOnlyWrites(plan);
  const prefixes = (HARNESSES[plan.harness].projectWallWrites?.prefixes ?? []).map(own => ` (prefix ${sbpl(canonicalPath(join(plan.home, own)))})`);
  const profile = [
    "(version 1)",
    "(allow default)",
    ...(projectOnly ? [
      "; Its own sandbox cannot run inside this one, or it asks no one, so this wall keeps its writes where that sandbox",
      "; would: the project, its own folders, the temporary folders and the terminal devices.",
      `(deny file-write* (subpath "/"))`,
      `(allow file-write* (subpath ${sbpl(canonicalPath(plan.cwd))})${ownWritableFolders(plan).map(own => ` (subpath ${sbpl(canonicalPath(own))})`).join("")}` +
        `${prefixes.join("")}${keychainWrites(plan)} (subpath ${sbpl(canonicalPath(plan.tempDir ?? tmpdir()))}) (subpath "/private/tmp") (subpath "/dev"))`,
    ] : []),
    "; AgenC Desktop: an outside agent may not read or write these.",
    ...denied.map(path => `(deny file-read* file-write* (subpath ${sbpl(path)}))`),
    // A file rule does not stop connect(): a socket inside a denied folder still answered a walled program (measured on
    // macOS 27.2). Core's daemon in ~/.agenc takes any program of the same user as its owner, the wallet's is here too.
    "; Nor connect to a socket in any of them: the wallet's, Core's daemon, an agent of the person's (gpg, Docker).",
    ...denied.map(path => `(deny network-outbound (remote unix-socket (subpath ${sbpl(path)})))`),
    // SSH_AUTH_SOCK is dropped from the environment, but launchd's ssh agent socket is found by its folder's name. A tmux
    // server of the person's runs any command it is sent, outside this wall; the agent's own goes in its private folder.
    "; Nor the person's ssh agent, or a tmux server of theirs, which runs what it is sent outside this wall.",
    `(deny network-outbound (remote unix-socket (regex #"^/private/var/run/com\\.apple\\.launchd\\.[^/]+/Listeners$")))`,
    `(deny network-outbound (remote unix-socket (subpath ${sbpl(canonicalPath(personTmuxDir(plan.uid)))})))`,
    // An agent that hands its work to a daemon of its own: one the person started runs it outside this wall.
    ...[...HARNESSES[plan.harness].outsideSockets ?? [], ...HARNESSES[plan.harness].sharedSockets ?? []]
      .map(socket => `(deny network-outbound (remote unix-socket (literal ${sbpl(canonicalPath(join(plan.home, socket)))})))`),
    // Hermes Agent from a home of Desktop's own: that home back (its gateway's socket is there), and of the person's
    // Hermes folder only what it runs from, read only, but for the lock and lease files it takes there.
    ...(plan.privateHome !== undefined ? [
      "; Its own home, which Desktop keeps for this chat, and the install it runs from: read only but for its locks.",
      `(allow file-read* file-write* (subpath ${sbpl(canonicalPath(plan.privateHome.home))}) (subpath ${sbpl(canonicalPath(plan.privateHome.runtime))}))`,
      // One path per socket rule: a second one in the same rule is not a second place (measured on macOS 27.2).
      `(allow network-outbound (remote unix-socket (subpath ${sbpl(canonicalPath(plan.privateHome.home))})))`,
      `(allow network-outbound (remote unix-socket (subpath ${sbpl(canonicalPath(plan.privateHome.runtime))})))`,
      `(allow file-read*${plan.privateHome.installRead.map(folder => ` (subpath ${sbpl(canonicalPath(folder))})`).join("")})`,
      // The folders that hold them, as a name only (no listing): SQLite in Hermes's Python resolves its database's whole
      // path and fails to open it when the home's folder cannot be looked at (measured on macOS 27.2).
      `(allow file-read-metadata${[...new Set([plan.privateHome.home, plan.privateHome.runtime, ...plan.privateHome.installRead]
        .map(folder => dirname(canonicalPath(folder))))]
        .map(folder => ` (literal ${sbpl(folder)})`).join("")})`,
      // A regular expression literal keeps its backslashes as written (the ssh agent rule above is one).
      ...plan.privateHome.installLocks.map(pattern => `(allow file-read* file-write* (regex #"${pattern.replace(/"/g, '\\"')}"))`),
    ] : []),
    // On 2026-11-18 the kit's passphrase dialog (osascript's display dialog) opened from a chat while the person typed
    // elsewhere and caught what they typed. A program that can reach the window server can always do that.
    "; No window and no dialog: the window server (its own windows, dialogs and key events), the system's alerts",
    "; (CFUserNotification, which can carry a password field) and Touch ID or password sheets are out of reach.",
    `(deny mach-lookup ${MACOS_DIALOG_SERVICES.map(name => `(global-name ${sbpl(name)})`).join(" ")})`,
    // A program LaunchServices starts is launchd's, not the agent's: it runs outside this wall, with nothing denied.
    // An Apple Event to an app that is not running starts it the same way, before the app refuses the event.
    "; Nothing started for it outside this wall: nothing opened through LaunchServices (an app, a web page, a .command",
    "; file for Terminal), and no Apple Event, which starts a program that is not running.",
    "(deny lsopen)",
    "(deny appleevent-send)",
    // authd asks the sandbox before it grants a right, and a right it may not grant needs no prompt: osascript's
    // do shell script with administrator privileges and security authorize -u fail at once instead of asking.
    "; No system password prompt: authd grants it no right.",
    "(deny authorization-right-obtain)",
    // Without the keychain files a keychain it makes itself can still raise a SecurityAgent prompt: securityd shows it.
    ...(HARNESSES[plan.harness].keychain === true ? [] : [
      "; No keychain at all for an agent whose sign-in is not there: no securityd, so no keychain prompt either.",
      `(deny mach-lookup (global-name "com.apple.SecurityServer"))`,
    ]),
    // Without this a walled agent could stop Desktop, Core, the wallet or any other program of the person (kill, pkill,
    // or kill 0 from a chat, which runs in Desktop's process group). Measured on macOS 27.2: (target children) misses a
    // child's children and what a finished shell left running, and (target pgrp) and (target others) follow the process
    // group. Every sandbox-exec run is a sandbox of its own, even from one profile, so chats cannot signal each other.
    "; Signals reach only this sandbox: the agent and every process it started, which inherit it.",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    // Signal 0 delivers nothing and only says whether a process is there, which `kill -0` tells apart anyway (EPERM or
    // ESRCH) and pgrep lists. Refusing it made liveness checks read a live process as dead: Claude Code 2.1.327 then
    // deletes a running IDE's lock file. launchctl kill, bootout and proc_terminate stay refused with it (measured).
    "; Except signal 0, which delivers nothing: liveness checks keep working.",
    "(allow signal (signal-number 0))",
    "",
  ].join("\n");
  return { file: "/usr/bin/sandbox-exec", args: ["-f", profilePath, program.file, ...program.args],
    unset: [...DROPPED_ENV], files: [{ name: "agenc-outside-agent.sb", content: profile }] };
}

/** Whether this computer can confine an outside agent, and with what. */
export function confinementAvailable(platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync): { ok: true; tool: string } | { ok: false; reason: string } {
  if (platform === "win32") return exists(windowsLauncher()) ? {ok:true,tool:windowsLauncher()} : {ok:false,reason:"The Windows project launcher is missing."};
  if (platform === "linux") return exists("/usr/bin/bwrap") ? { ok: true, tool: "/usr/bin/bwrap" }
    : { ok: false, reason: "Install bubblewrap to use your own agents with Market." };
  if (platform === "darwin") return exists("/usr/bin/sandbox-exec") ? { ok: true, tool: "/usr/bin/sandbox-exec" }
    : { ok: false, reason: "This Mac has no sandbox-exec." };
  return { ok: false, reason: "Your own agents can use Market on Linux and macOS for now." };
}
