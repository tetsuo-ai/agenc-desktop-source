/**
 * Starts an outside agent's CLI so it cannot read what is not its own: the
 * wallet's files and socket, Desktop's user data and what lies beside it, Core's
 * home (~/.agenc), ~/.ssh and the usual credential stores, the data of browsers,
 * messengers, password managers and wallets, histories and password files
 * (privatePlaces.ts), the other harness's login, the desktop keyring, and other
 * processes. It keeps the network, the project folder, the person's other files and
 * its own config folder, but writes to no place a program is started from by itself
 * (START_PLACES: shell start files, login items, git's settings).
 *
 * Linux: bubblewrap. The whole file system is bound as it is, then every
 * denied folder is covered with an empty tmpfs and every denied file with
 * /dev/null. /tmp, the configured temp folder and the runtime folder (/run/user/<uid>, where the D-Bus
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
import { DSH_HARNESS } from "../../shared/outsideAgents.js";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { AGENT_OWN_VARIABLES, AGENT_PREFIXES, AGENT_SESSION_PREFIXES, AGENT_SESSION_VARIABLES, PROVIDER_VARIABLES } from "./agentEnvironmentNames.js";
import { HARNESSES, dshSystemEnv, type HarnessId } from "./harnesses.js";
import { outsideWorktreesFolder, privateChatsRoot } from "./privateChats.js";
import {
  HISTORIES, LINUX_PACKAGE_FOLDERS, LINUX_START_FOLDERS, MAC_PRODUCTS, MAC_TOOL_FOLDERS, PRIVATE_LINUX_NAMES, PRIVATE_MAC_PATTERNS, PRIVATE_PLACES, regexText, START_PLACES,
  WRITTEN_IN_START_PLACES,
} from "./privatePlaces.js";
import { jobsFolder, jobWorktreesFolder } from "../delegation/jobWorktree.js";

/** Folders and files under the home folder that no outside agent reads. */
export const DENIED_HOME_PATHS: readonly string[] = [
  ".ssh", ".agenc", ".gnupg", ".aws", ".azure", ".kube", ".docker", ".config/gcloud", ".config/gh", ".config/hub",
  ".netrc", ".git-credentials", ".npmrc", ".pypirc", ".local/share/keyrings", ".password-store", ".pki", ".config/solana",
  ".Xauthority",
  // The person's own apps by the names each system and package gives them, histories, password files, AgenC's other programs.
  ...PRIVATE_PLACES,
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
 * What Desktop keeps beside a user data folder, closed to every agent as that folder is: the Hermes Agent homes, the
 * folders of chats with no project, and delegated jobs' worktrees with the empty hooks folder Desktop's git runs with.
 */
export function besideUserData(userDataPath: string): string[] {
  return [desktopHermesRoot(userDataPath), privateChatsRoot(userDataPath), jobsFolder(userDataPath)];
}

/**
 * Every folder of Desktop's own in the person's app data folder, whichever profile runs: Electron's default profile and
 * AgenC's, what lies beside each, the outside chats' worktrees, and any other folder there that carries AgenC's name.
 */
export function desktopFolders(appDataPath: string): string[] {
  let named: string[] = [];
  try { named = readdirSync(appDataPath).filter(name => name.startsWith("AgenC")).map(name => join(appDataPath, name)); } catch { /* none yet */ }
  return [...new Set([...["Electron", "AgenC"].map(name => join(appDataPath, name)).flatMap(profile => [profile, ...besideUserData(profile)]),
    outsideWorktreesFolder(appDataPath), ...named])];
}

/**
 * Where those homes' gateways put their control sockets, denied to every other agent too. A socket's path holds at
 * most 104 bytes on macOS, and a home's is longer, so Hermes binds it under XDG_RUNTIME_DIR and leaves a pointer in the
 * home (hermes-agent gateway/control_socket.py); without one of Desktop's own it would be the shared temporary folder,
 * which every other agent's wall reaches.
 */
export function desktopHermesRuntimeRoot(uid: number, platform = process.platform): string {
  return join(platform === "linux" ? "/tmp" : "/private/tmp", `agenc-hermes-${uid}`);
}

export interface ConfinementPlan {
  readonly harness: HarnessId;
  readonly home: string;
  readonly cwd: string;
  /** The person's DSH_HOME, if set. Only dsh may use it, just as for ~/.dsh. */
  readonly dshHome?: string;
  /** Desktop's user data folder (the wallet store lives inside it). */
  readonly userDataPath: string;
  /** Desktop's private control socket folder: the bridge connects there. It is Desktop's alone to change. */
  readonly controlSocketDir?: string;
  /** The folder holding the wallet's socket. */
  readonly walletSocketDir: string;
  /** This launch's private config folder. */
  readonly configDir: string;
  /** Any other path to deny (e.g. Electron's dev profile). */
  readonly extraDenied?: readonly string[];
  /** Denied places the person's variables put elsewhere (`movedPlaces`). */
  readonly moved?: readonly string[];
  /** Where outside chats' worktrees go (`outsideWorktreesFolder`), one folder per chat: denied but for this chat's own. */
  readonly worktreesRoot?: string;
  /** The person's temporary folder. Linux gives the agent an empty one at this path. Default: the system's. */
  readonly tempDir?: string;
  /** This run's wall when it differs from the harness's own: "project" for a run that asks no one (Claude Code's bypass). */
  readonly writes?: "everywhere" | "project";
  /** Hermes Agent run from a home of Desktop's own instead of the person's folders. */
  readonly privateHome?: PrivateHomeRules;
  readonly uid: number;
}

/** Whether this run's writes stay in the project, its own folders and the temporary folders. */
function projectOnlyWrites(plan: Pick<ConfinementPlan, "harness" | "writes">): boolean {
  return (plan.writes ?? HARNESSES[plan.harness].writes) === "project";
}

/** Resolve dsh's home before changing to the project. Its documented tilde and blank handling are in dsh-home-paths. */
export function dshHomePath(home: string, setting: string | undefined): string {
  if (!setting?.trim()) return join(home, DSH_HARNESS.ownHome[0]);
  if (setting === "~") return home;
  return resolve(/^~[\\/]/.test(setting) ? join(home, setting.slice(2)) : setting);
}

/**
 * The folders a project-only wall leaves writable for this harness: its own under the home folder, then those it also
 * writes; a run from a home of Desktop's own writes that home instead.
 */
function ownWritableFolders(plan: ConfinementPlan): string[] {
  if (plan.harness === "dsh" && plan.dshHome) return [plan.dshHome];
  if (plan.privateHome !== undefined) return [plan.privateHome.home, plan.privateHome.runtime];
  const spec = HARNESSES[plan.harness];
  return [...spec.ownHome, ...(spec.projectWallWrites?.folders ?? [])].map(own => join(plan.home, own));
}

/** Where macOS mounts the volume that holds the person's files. Its folders are at the root too (firmlinks): /Users is one. */
const MAC_DATA_VOLUME = "/System/Volumes/Data";

/** The system's own realpath, which also gives each name as it is on the disk. Windows keeps Node's, for its drive letters. */
const systemRealpath: (path: string) => string = process.platform === "win32" ? realpathSync : realpathSync.native;

/** Whether two paths are one file: the same inode on the same volume. */
function sameFile(one: string, other: string): boolean {
  try {
    const [a, b] = [statSync(one), statSync(other)];
    return a.ino === b.ino && a.dev === b.dev;
  } catch { return false; }
}

/**
 * The path with every link resolved, so a rule names the file the kernel sees. macOS's sandbox matches canonical
 * paths only (/var and /tmp are links into /private, and $TMPDIR, where the wallet's socket lives, is under /var),
 * and a link must not let a project or a read slip past a denied folder. On a Mac's usual volume `~/.SSH` is `~/.ssh`,
 * and a rule must say it as the folder is called on the disk. A path through the data volume's own mount point is named
 * as it is at the root. A path that does not exist yet keeps its missing tail under its nearest existing folder.
 */
export function canonicalPath(path: string, realpath: (path: string) => string = systemRealpath,
  same: (one: string, other: string) => boolean = sameFile): string {
  const absolute = resolve(path);
  const tail: string[] = [];
  let head = absolute;
  for (;;) {
    try {
      let real = realpath(head);
      if (real.startsWith(`${MAC_DATA_VOLUME}/`)) {
        const atRoot = real.slice(MAC_DATA_VOLUME.length);
        if (same(atRoot, real)) real = atRoot;
      }
      return join(real, ...[...tail].reverse());
    } catch {
      const parent = dirname(head);
      if (parent === head) return absolute;
      tail.push(basename(head));
      head = parent;
    }
  }
}

/** The devices are everybody's, whatever leads to one: no list of places ever holds a path in here. */
const DEVICES = "/dev";

/** Whether there is something at the path that is neither a file nor a folder: a device, a socket or a pipe. */
function isSpecial(path: string): boolean {
  try {
    const stat = statSync(path);
    return !stat.isFile() && !stat.isDirectory();
  } catch { return false; }
}

/**
 * A place of the person's as the wall closes it: where its links lead. It is closed under its own name instead when it is a
 * link to a device, a socket or a pipe, which other programs need (a history switched off with a link to /dev/null), or,
 * with `within`, to anything outside that folder.
 */
function closedAt(path: string, within?: string): string {
  const named = join(canonicalPath(dirname(path)), basename(path));
  const real = canonicalPath(path);
  return real !== named && (isSpecial(real) || (within !== undefined && !inside(real, within))) ? named : real;
}

/** Places under the home folder as the wall closes them. A history that is a link is closed only within that folder. */
function closedInHome(home: string, places: readonly string[]): string[] {
  const within = canonicalPath(home);
  return places.map(place => closedAt(join(home, place), HISTORIES.includes(place) ? within : undefined));
}

/** Private files whose folder carries a product's and a version's name, as they are on the disk now. */
function namedInHome(home: string): string[] {
  const names = (folder: string): string[] => { try { return readdirSync(folder); } catch { return []; } };
  return PRIVATE_LINUX_NAMES.flatMap(({ folder, products, file }) => {
    const at = join(home, folder);
    return (products ? names(at).map(name => join(at, name)) : [at]).flatMap(inner => names(inner).filter(name => file.test(name)).map(name => closedAt(join(inner, name))));
  });
}

/**
 * Where Core's daemon puts its socket when the one in its home would be too long for a socket path (a long
 * AGENC_HOME): `/tmp/agenc-<uid>`, as agenc-sdk's local-endpoint.mjs names it. The daemon takes any program of the
 * same user that connects there, so no outside agent may.
 */
export function coreDaemonFallbackDir(uid: number): string {
  return `/tmp/agenc-${uid}`;
}

/** Core's own files for its sessions, in the folder of the same name in the temporary folder (its runtime-options.ts). */
export function coreSessionTempDir(tempDir: string, uid: number): string {
  return join(tempDir, `agenc-${uid}`);
}

/**
 * How the names of Desktop's own temporary folders start: each launch's private folder with its settings and its wall
 * (`agenc-oa-`, and the sign-in, usage and version checks'), the control sockets, paid jobs' project folders, the wallet's process
 * guard, the update being installed, and the folders Desktop's git, its browser pane and its other helpers work in. On
 * Linux the wall's temporary folder is its own and holds none of them. On macOS it is the person's, where Desktop, launchd and git
 * read what lies in them, so each is closed to every agent but the launch it was made for. wallTemp.test.ts keeps this
 * list complete.
 */
export const DESKTOP_TEMP_NAMES = [
  "agenc-oa-", "agenc-signin-", "agenc-usage-", "agenc-version-", "agenc-dc-", "agenc-market-job-", "wallet-guard-", "agenc-pin-",
  "agenc-update-", "agenc-bundle-info-", "agenc-restore-", "agenc-goal-init-", "agenc-composer-index-", "agenc-checkpoint-",
  "agenc-commit-", "agenc-display-", "agenc-cli-output-", "agenc-browser-downloads-",
] as const;

/** The person's tmux servers' sockets (tmux's default folder, `/tmp/tmux-<uid>`, without TMUX_TMPDIR). */
export function personTmuxDir(uid: number): string {
  return `/tmp/tmux-${uid}`;
}

/**
 * macOS: other servers of the person's that run, open or hand out what they are asked, as tmux's does, by their usual names
 * in the temporary folder, as a regular expression: screen, tmate, Emacs, Neovim, zellij, Alacritty and kitty, Podman's
 * machine and VirtualBox; an ssh agent a shell started, and Bitwarden's (rbw); VS Code and the editors built on it; the one a
 * running browser, or an app built on one, keeps for a second start of it; and, but for Claude Code, whose it is, Claude's
 * extension in the person's browser. On Linux they lie in the temporary or the runtime folder, which the wall replaces.
 */
function macServerSockets(tempFolders: readonly string[], uid: number, harness: HarnessId): string {
  const folders = ["\\.screen", "screens", "uscreens", `tmate-${uid}`, `emacs${uid}`, "nvim\\.[^/]+", `zellij-${uid}`, "podman", "\\.vbox-[^/]+-ipc", `rbw-${uid}`,
    ...(harness === "claude-code" ? [] : ["claude-mcp-browser-bridge-[^/]+"])];
  const sockets = ["Alacritty-[^/]+\\.sock", "kitty[^/]*", "vscode-[^/]+\\.sock", "ssh-[^/]+/agent\\.[^/]+", "[^/]+/SingletonSocket"];
  return `^(${tempFolders.map(regexText).join("|")})/((${folders.join("|")})(/|$)|(${sockets.join("|")})$)`;
}

/** macOS: the sockets of container engines and virtual machines that the system keeps for everybody. */
const MAC_ENGINE_SOCKETS = ["/private/var/run/docker.sock", "/private/var/run/multipass_socket"] as const;

/**
 * The person's IBus folders where XDG_CACHE_HOME and XDG_CONFIG_HOME move them out of ~/.cache and ~/.config (which
 * DENIED_HOME_PATHS covers): IBus keeps its bus in $XDG_CACHE_HOME/ibus and the file naming it in $XDG_CONFIG_HOME/ibus.
 */
export function movedInputMethodPaths(env: NodeJS.ProcessEnv): string[] {
  return [env.XDG_CACHE_HOME, env.XDG_CONFIG_HOME].filter((dir): dir is string => typeof dir === "string" && isAbsolute(dir))
    .map(dir => join(dir, "ibus"));
}

/** The folders of ~ the XDG variables move, and what lies in them by default. */
const XDG_FOLDERS: ReadonlyArray<readonly [variable: string, usual: string]> = [
  ["XDG_CONFIG_HOME", ".config/"], ["XDG_CACHE_HOME", ".cache/"], ["XDG_DATA_HOME", ".local/share/"], ["XDG_STATE_HOME", ".local/state/"]];

/** Variables that say where one private place is: its folder or file, or several with ":" between them. */
const PLACE_VARIABLES: readonly string[] = ["GNUPGHOME", "PASSWORD_STORE_DIR", "DOCKER_CONFIG", "KUBECONFIG", "AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE",
  "AZURE_CONFIG_DIR", "CLOUDSDK_CONFIG", "GOOGLE_APPLICATION_CREDENTIALS", "GH_CONFIG_DIR", "NPM_CONFIG_USERCONFIG", "npm_config_userconfig", "NETRC", "PGPASSFILE",
  "HISTFILE", "COLIMA_HOME", "LIMA_HOME", "MINIKUBE_HOME", "PM2_HOME"];

/** Variables that move an agent's own folder, with its sign-in, and what of it they name. */
const AGENT_HOME_VARIABLES: ReadonlyArray<readonly [variable: string, below: string]> = [["CLAUDE_CONFIG_DIR", ""], ["CODEX_HOME", ""], ["GROK_HOME", ""],
  ["GEMINI_CLI_HOME", ".gemini"], ["OPENCODE_CONFIG_DIR", ""], ["HERMES_HOME", ""], ["PI_CODING_AGENT_DIR", ""]];

/**
 * The places this wall denies under the home folder, where the person's own variables put them: below their XDG folders,
 * and wherever a tool's or another agent's variable says. A variable this agent's own docs name is its own to read (its
 * sign-in may be there). A file the project holds stays the project's, and nothing that holds the project or the home
 * folder counts as a private place.
 */
export function movedPlaces(env: NodeJS.ProcessEnv, harness: HarnessId, folders: { readonly home: string; readonly cwd: string }): string[] {
  const own = new Set(AGENT_OWN_VARIABLES[harness] ?? []);
  const usual = [...DENIED_HOME_PATHS, ...(Object.keys(HARNESSES) as HarnessId[]).filter(id => id !== harness).flatMap(id => HARNESSES[id].ownHome)
    .filter(path => !HARNESSES[harness].ownHome.includes(path))];
  const moved = [
    ...XDG_FOLDERS.flatMap(([variable, folder]) => {
      const to = env[variable];
      return to !== undefined && isAbsolute(to) ? usual.filter(path => path.startsWith(folder)).map(path => join(to, path.slice(folder.length))) : [];
    }),
    ...PLACE_VARIABLES.filter(variable => !own.has(variable)).flatMap(variable => (env[variable] ?? "").split(delimiter)),
    ...AGENT_HOME_VARIABLES.filter(([variable]) => !own.has(variable) && env[variable]).map(([variable, below]) => join(env[variable]!, below)),
  ];
  const home = canonicalPath(folders.home);
  const cwd = canonicalPath(folders.cwd);
  return [...new Set(moved.filter(path => isAbsolute(path)).map(path => closedAt(path)))]
    .filter(path => !inside(path, DEVICES) && !inside(home, path) && !inside(cwd, path) && (!inside(path, cwd) || inside(home, cwd)));
}

/**
 * The wall of a check Desktop makes by itself (an agent's version, its sign-in, its plan), from an empty folder made for
 * it. The person is asked nothing meanwhile, so it writes in the agent's own folders only, whatever the agent's chats may.
 */
export function checkPlan(deps: Pick<ConfinementPlan, "home" | "userDataPath" | "walletSocketDir" | "extraDenied">
  & { readonly uid?: number; readonly placeEnv?: () => NodeJS.ProcessEnv }, harness: HarnessId, folder: string, env: NodeJS.ProcessEnv): ConfinementPlan {
  return { harness, home: deps.home, dshHome: dshHomePath(deps.home, env.DSH_HOME), cwd: folder, configDir: folder, controlSocketDir: folder,
    walletSocketDir: deps.walletSocketDir, userDataPath: deps.userDataPath, writes: "project",
    moved: movedPlaces(deps.placeEnv?.() ?? env, harness, { home: deps.home, cwd: folder }), uid: deps.uid ?? process.getuid?.() ?? 0,
    ...(deps.extraDenied ? { extraDenied: deps.extraDenied } : {}) };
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
export function deniedPaths(plan: Pick<ConfinementPlan, "harness" | "home" | "userDataPath" | "walletSocketDir" | "extraDenied" | "moved" | "worktreesRoot" | "tempDir" | "dshHome">
  & { readonly uid?: number; readonly privateHome?: PrivateHomeRules | undefined }): string[] {
  const otherHarnesses = (Object.keys(HARNESSES) as HarnessId[]).filter(id => id !== plan.harness)
    .flatMap(id => HARNESSES[id].ownHome)
    // A folder both CLIs would share is never denied to its owner.
    .filter(path => !HARNESSES[plan.harness].ownHome.includes(path));
  // Run from a home of Desktop's own, its folders under the person's home are the person's, denied like any other's.
  const own = plan.privateHome !== undefined ? HARNESSES[plan.harness].ownHome : [];
  const keychain = HARNESSES[plan.harness].keychain === true ? [] : [join(plan.home, KEYCHAIN_PATHS.home), KEYCHAIN_PATHS.system];
  const all = [
    ...keychain,
    ...(plan.harness !== "dsh" && plan.dshHome ? [plan.dshHome] : []),
    ...[...otherHarnesses, ...own].map(path => join(plan.home, path)),
    plan.userDataPath,
    ...besideUserData(plan.userDataPath),
    ...(plan.worktreesRoot !== undefined ? [plan.worktreesRoot] : []),
    desktopHermesRuntimeRoot(plan.uid ?? process.getuid?.() ?? 0),
    plan.walletSocketDir,
    join(plan.tempDir ?? tmpdir(), "agenc-market-" + (plan.uid ?? process.getuid?.() ?? 0)),
    standaloneWalletSocketDir(plan.tempDir ?? tmpdir(), plan.uid ?? process.getuid?.() ?? 0),
    coreDaemonFallbackDir(plan.uid ?? process.getuid?.() ?? 0),
    coreSessionTempDir(plan.tempDir ?? tmpdir(), plan.uid ?? process.getuid?.() ?? 0),
    ...(plan.extraDenied ?? []),
    ...(plan.moved ?? []),
  ].map(path => closedAt(path));
  return [...new Set([...closedInHome(plan.home, DENIED_HOME_PATHS), ...namedInHome(plan.home), ...all])].filter(path => !inside(path, DEVICES)).sort();
}

function inside(path: string, folder: string): boolean {
  const rel = relative(folder, path);
  // A name may start with two dots ("..notes"): only a step up leads out.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** A chat's own folder in a denied place that holds one folder per chat, and that place. */
export interface OwnChatFolder {
  readonly folder: string;
  readonly place: string;
}

/**
 * The folder this chat works in, when it lies in a place that holds one folder per chat: its private folder, its job's
 * worktree or its own. Such a place is denied as a whole, so no agent sees another chat's folder, one made later among
 * them; the wall gives this one back. Null for a project of the person's.
 */
export function ownChatFolder(plan: Pick<ConfinementPlan, "cwd" | "userDataPath" | "worktreesRoot">): OwnChatFolder | null {
  const cwd = canonicalPath(plan.cwd);
  const chats = privateChatsRoot(plan.userDataPath);
  const jobs = jobsFolder(plan.userDataPath);
  // Each place, and the folder in it whose entries are the chats'.
  const places = [[chats, chats], [jobs, jobWorktreesFolder(jobs)], ...(plan.worktreesRoot !== undefined ? [[plan.worktreesRoot, plan.worktreesRoot]] : [])];
  for (const [place, holder] of places as Array<[string, string]>) {
    const entries = canonicalPath(holder);
    if (cwd === entries || !inside(cwd, entries)) continue;
    return { folder: join(entries, relative(entries, cwd).split(sep)[0]!), place: canonicalPath(place) };
  }
  return null;
}

/**
 * The repository of a worktree, when that repository lies in one of those places itself (a job started from a chat with
 * no project): git in the worktree works through it. Only one that names the worktree back counts, as git itself keeps it.
 */
function worktreeRepository(folder: string): string | null {
  const read = (path: string): string => {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 8192) throw new Error("not git's own file");
    return readFileSync(path, "utf8").trim();
  };
  try {
    const link = /^gitdir: (.+)$/.exec(read(join(folder, ".git")))?.[1];
    if (link === undefined) return null;
    const entry = canonicalPath(resolve(folder, link));
    const repository = dirname(dirname(entry));
    if (basename(dirname(entry)) !== "worktrees" || basename(repository) !== ".git") return null;
    return canonicalPath(resolve(entry, read(join(entry, "gitdir")))) === join(folder, ".git") ? repository : null;
  } catch { return null; }
}

/** What the wall gives back of a denied place that holds one folder per chat. */
interface GivenBack {
  readonly place: string;
  readonly folder: string;
  /** The part of it this run writes to: all of it, or in a project-only wall the project; null: it is only read. */
  readonly written: string | null;
}

/** The chat's own folder, and its worktree's repository where that lies in such a place too. */
function givenBack(plan: ConfinementPlan): GivenBack[] {
  const own = ownChatFolder(plan);
  if (own === null) return [];
  const projectOnly = projectOnlyWrites(plan);
  const repository = worktreeRepository(own.folder);
  const holder = repository === null ? null : ownChatFolder({ ...plan, cwd: repository });
  return [{ ...own, written: projectOnly ? canonicalPath(plan.cwd) : own.folder },
    ...(repository === null || holder === null ? [] : [{ place: holder.place, folder: repository, written: projectOnly ? null : repository }])];
}

/** The folders from `place` down to the one that holds `folder`. */
function foldersAbove(place: string, folder: string): string[] {
  const above: string[] = [];
  for (let at = dirname(folder); inside(at, place); at = dirname(at)) above.unshift(at);
  return above;
}

/**
 * Linux covers what exists when a chat starts. Desktop's own folders are made before that, empty and 0700, so one that is
 * first used while the chat runs is covered too.
 */
export function makeDesktopFolders(plan: Pick<ConfinementPlan, "userDataPath" | "worktreesRoot">): void {
  for (const folder of [...besideUserData(plan.userDataPath), ...(plan.worktreesRoot !== undefined ? [plan.worktreesRoot] : [])]) {
    try { mkdirSync(folder, { recursive: true, mode: 0o700 }); } catch { /* it cannot be made, so nothing can be kept in it */ }
  }
}

/**
 * The places a program is started from by itself, which this launch reads but never writes: each by its own name, and
 * where it leads when it is a link. A file the person's project holds stays the project's (a dotfiles folder opened as the
 * project, whose files the home folder links to), unless the project is the home folder itself or holds it; so does a
 * project that lies in such a place (a GNOME extension opened where GNOME loads it), but not what is beside it there.
 */
export function unwrittenPaths(plan: Pick<ConfinementPlan, "home" | "cwd">): string[] {
  const home = canonicalPath(plan.home);
  const cwd = canonicalPath(plan.cwd);
  const inProject = (path: string) => inside(path, cwd) && !inside(home, cwd);
  return [...new Set(START_PLACES.flatMap(place => {
    const named = join(canonicalPath(dirname(join(home, place))), basename(place));
    return [named, closedAt(named)];
  }))].filter(path => !inProject(path) && !inside(path, DEVICES)).sort();
}

/** The files in those places this launch writes all the same: where its wall leaves writes open, or in its project. */
function writtenInStartPlaces(plan: ConfinementPlan): string[] {
  const cwd = canonicalPath(plan.cwd);
  return WRITTEN_IN_START_PLACES.map(file => canonicalPath(join(plan.home, file)))
    .filter(path => !inside(path, DEVICES) && (!projectOnlyWrites(plan) || inside(path, cwd)));
}

/**
 * Linux protects what exists: the folders programs are started from, made empty before a chat whose wall leaves writes
 * open, with the file in them that stays written.
 */
export function makeStartFolders(plan: Pick<ConfinementPlan, "harness" | "writes" | "home">): void {
  if (projectOnlyWrites(plan)) return;
  const made = (make: () => void): void => { try { make(); } catch { /* it cannot be made here, nor by the agent */ } };
  for (const folder of LINUX_START_FOLDERS) made(() => { mkdirSync(join(plan.home, folder), { recursive: true, mode: 0o700 }); });
  for (const file of WRITTEN_IN_START_PLACES) made(() => { closeSync(openSync(join(plan.home, file), "a", 0o600)); });
}

/** The project folder may not be, or be inside, a denied place, but for the chat's own folder in one. */
export function assertProjectAllowed(plan: ConfinementPlan): void {
  const cwd = canonicalPath(plan.cwd);
  const deniedFolders = deniedPaths(plan);
  const own = ownChatFolder(plan);
  if (plan.harness === "dsh" && plan.dshHome) {
    // A configured home is a writable mount. Never bind a private folder or a whole home or system tree.
    const root = canonicalPath(plan.dshHome);
    if (inside(canonicalPath(plan.home), root) || inside("/tmp", root) || inside(`/run/user/${plan.uid}`, root)
      || deniedFolders.some(denied => inside(root, denied) || inside(denied, root))) {
      throw new Error("Choose a separate folder for DSH_HOME.");
    }
  }
  for (const denied of deniedFolders) {
    if (denied === own?.place) continue;
    if (inside(cwd, denied)) throw new Error("This folder holds private files, so an outside agent cannot be started in it.");
  }
  // On Linux the project is bound into the wall as it is: one that holds /tmp or the runtime folder would bring back
  // what the wall replaced with empty ones (the X server's socket, the session bus, the person's tmux and ssh agent).
  if (inside(canonicalPath("/tmp"), cwd) || inside(canonicalPath(`/run/user/${plan.uid}`), cwd) ||
      (process.platform === "linux" && cwd === canonicalPath(plan.tempDir ?? tmpdir()))) {
    throw new Error("This folder holds the computer's temporary files, so an outside agent cannot be started in it.");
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
  if (harness === "dsh") {
    const env = dshSystemEnv(base);
    for (const key of own) if (base[key] !== undefined) env[key] = base[key]!;
    return env;
  }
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

function isLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink(); } catch { return false; }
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
  "docker.sock", "docker", "podman", "containerd", "incus", "multipass_socket", "screen", "screens"] as const;

/** Linux: folders under /var that hold a container engine's or virtual machines' socket (LXD, Incus, Multipass): covered whole. */
export const LINUX_VAR_RUNNERS = ["/var/snap/lxd/common/lxd", "/var/lib/lxd", "/var/lib/incus", "/var/snap/multipass/common"] as const;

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
  // The root bind also includes a custom TMPDIR. Mount its canonical path after any parent
  // (such as a project containing a tmp folder), but before restoring individual children.
  const temp = canonicalPath(plan.tempDir ?? tmpdir());
  const runtime = `/run/user/${plan.uid}`;
  const children: string[] = [];
  const bind = (path: string) => {
    const resolved = canonicalPath(path);
    if (resolved === temp) return;
    const target = inside(resolved, temp) ? children : args;
    target.push("--bind", path, path);
  };
  if (projectOnly || ["/tmp", runtime, temp].some(root => inside(plan.cwd, root))) bind(plan.cwd);
  if (projectOnly && !plan.privateHome) {
    // Only what exists can be bound: a file a CLI saves through new siblings (Claude Code's config) stays as it is.
    for (const path of ownWritableFolders(plan)) {
      if (kind(path) !== null) bind(path);
    }
  }
  if (temp !== "/tmp" && temp !== runtime) args.push("--tmpfs", temp);
  args.push(...children);
  // Only paths that exist are covered: with / bound writable, bubblewrap
  // would create a missing mount point in the person's real home folder.
  const cover = (path: string) => {
    // A mount at a link lands where it leads, which is what such a place was kept out of.
    if (isLink(path)) return;
    const what = kind(path);
    if (what === "dir") args.push("--tmpfs", path);
    else if (what === "file") args.push("--ro-bind", "/dev/null", path);
  };
  // Read only, whatever is writable around them, and before the covers: one of them holds a file that is closed (git's
  // credentials), and a later mount hides an earlier one below it. A link cannot be mounted over, so where it leads is.
  const unwritten = unwrittenPaths(plan);
  for (const path of unwritten) {
    const emptied = ["/tmp", runtime, temp].some(own => inside(path, own)) && !inside(path, plan.cwd);
    if (emptied || kind(path) === null || canonicalPath(path) !== path) continue;
    args.push("--ro-bind", path, path);
    for (const file of writtenInStartPlaces(plan)) if (inside(file, path) && kind(file) === "file") args.push("--bind", file, file);
  }
  // A project that lies in such a place is written all the same.
  const cwd = canonicalPath(plan.cwd);
  if (unwritten.some(place => inside(cwd, place))) args.push("--bind", cwd, cwd);
  // No container engine (root on this computer), wherever it keeps its socket under /var.
  for (const path of LINUX_VAR_RUNNERS) cover(path);
  const back = givenBack(plan);
  // Sorted, so what is denied inside a folder that is given back still follows it.
  for (const path of deniedPaths(plan)) {
    if (inside(path, "/tmp") && !inside(path, plan.cwd)) continue; // already empty outside the restored project
    cover(path);
    // The chat's own folder over the cover again, written to as any project of this wall is.
    for (const { folder, written } of back.filter(({ place }) => place === path)) {
      if (written !== folder) args.push("--ro-bind", folder, folder);
      if (written !== null) args.push("--bind", written, written);
    }
  }
  // Both the Hermes viewer and its gateway need the same private
  // socket. Restore only this home and the three read-only install trees
  // after covering ~/.hermes and the other Desktop homes.
  if (plan.privateHome) {
    const { home, runtime, installRead } = plan.privateHome;
    const roots = ["hermes-agent", "tools", "installs"].map(name => join(canonicalPath(plan.home), ".hermes", name));
    if (installRead.some(path => !roots.includes(canonicalPath(path))) ||
        dirname(canonicalPath(home)) !== desktopHermesRoot(canonicalPath(plan.userDataPath)) ||
        dirname(canonicalPath(runtime)) !== desktopHermesRuntimeRoot(plan.uid, "linux"))
      throw new Error("Hermes Agent needs its own folders.");
    for (const path of installRead) args.push("--ro-bind", path, path);
    for (const path of [home, runtime]) args.push("--bind", path, path);
  }
  // Bound back in after the fresh /tmp: only what this launch needs. The control socket's folder read only, which a
  // connection does not mind: every other chat's connection to Desktop goes through it too.
  if (plan.controlSocketDir) args.push("--ro-bind", plan.controlSocketDir, plan.controlSocketDir);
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

/** An SBPL regular expression literal, which keeps its backslashes as written. */
function sbplRegex(pattern: string): string {
  return `#"${pattern.replace(/"/g, '\\"')}"`;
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

/**
 * macOS: every folder above a denied place. The sandbox goes by a file's path at that moment, so none of them may be
 * renamed or removed: what lies in it would then have a path no rule names. (On Linux a cover moves with its folder.)
 */
function foldersHolding(places: readonly string[]): string[] {
  const holding = new Set<string>();
  for (const place of places) {
    for (let folder = dirname(place); !holding.has(folder); folder = dirname(folder)) holding.add(folder);
  }
  return [...holding].sort();
}

/**
 * macOS: many denied places in one rule for each folder most of them lie in. The sandbox compares the path of every file
 * operation with one rule after the other, so a file elsewhere, such as the project's, is compared with those few folders
 * and not with each place. Returns the rules and the places that lie in none of those folders.
 */
function groupedDenies(home: string, places: readonly string[]): { readonly rules: string[]; readonly rest: string[] } {
  const groups = [
    ...["Library", ".config", ".cache", ".local"].map(name => ({ folder: `(subpath ${sbpl(join(home, name))})`, holds: (path: string) => inside(path, join(home, name)) })),
    { folder: `(regex ${sbplRegex(`^${regexText(home)}/\\.`)})`, holds: (path: string) => path.startsWith(`${home}/.`) },
  ];
  const rest = [...places];
  const rules = groups.flatMap(({ folder, holds }) => {
    const held = places.filter(path => rest.includes(path) && holds(path));
    for (const path of held) rest.splice(rest.indexOf(path), 1);
    return held.length === 0 ? []
      : [`(deny file-read* file-write* (require-all ${folder} (require-any${held.map(path => ` (subpath ${sbpl(path)})`).join("")})))`];
  });
  return { rules, rest };
}

/** A sandbox-exec profile and command that run `program` confined (macOS). */
export function seatbeltCommand(plan: ConfinementPlan, program: { file: string; args: readonly string[] },
  profilePath: string): ConfinedCommand {
  const home = canonicalPath(plan.home);
  const linuxOnly = LINUX_PACKAGE_FOLDERS.map(folder => join(home, folder));
  const denied = deniedPaths(plan).filter(path => !linuxOnly.some(folder => inside(path, folder)));
  const appPlaces = new Set(closedInHome(home, PRIVATE_PLACES));
  const grouped = groupedDenies(home, denied.filter(path => appPlaces.has(path)));
  const projectOnly = projectOnlyWrites(plan);
  const back = givenBack(plan);
  const wallFile = canonicalPath(profilePath);
  const holding = foldersHolding([...denied, ...PRIVATE_MAC_PATTERNS.map(({ folder }) => join(home, folder, "any"))]);
  const unwritten = unwrittenPaths(plan);
  const temp = [...new Set([canonicalPath(plan.tempDir ?? tmpdir()), "/private/tmp"])];
  const desktopTemp = `^(${temp.map(regexText).join("|")})/(${DESKTOP_TEMP_NAMES.map(regexText).join("|")})`;
  // This launch's own of them: its private folder, and a check's empty one.
  const ownFolders = [...new Set([plan.configDir, plan.cwd].map(path => canonicalPath(path)))];
  const ownTemp = ownFolders.filter(path => new RegExp(desktopTemp).test(path));
  // And the folder of the control socket it was given: to connect there, and to change nothing in it, because every other
  // chat's connection to Desktop goes through it too. (A check has one folder of its own for all of these.)
  const control = plan.controlSocketDir === undefined ? null : canonicalPath(plan.controlSocketDir);
  const controlRules = control === null || ownFolders.some(own => inside(control, own)) ? [] : [
    `(deny file-write* (subpath ${sbpl(control)}))`, `(allow file-read* (subpath ${sbpl(control)}))`,
    `(allow network-outbound (remote unix-socket (subpath ${sbpl(control)})))`];
  // Other apps' folders stay whole where they are. This chat's own among them do not: the one it is given back, a home of
  // its own, and a project the person opened there, unless that is an app's folder itself.
  const support = join(home, "Library", "Application Support");
  const project = canonicalPath(plan.cwd);
  const ownThere = [...back.flatMap(({ written }) => written === null ? [] : [written]),
    ...(plan.privateHome === undefined ? [] : [plan.privateHome.home, plan.privateHome.runtime].map(path => canonicalPath(path))),
    ...(project !== support && inside(project, support) && dirname(project) !== support ? [project] : [])];
  const wholeFolders = (areas: readonly string[], but: readonly string[]): string => `(require-all (vnode-type DIRECTORY) (require-any ` +
    `${areas.map(area => `(subpath ${sbpl(area)})`).join(" ")})${[...new Set(but)].map(own => ` (require-not (subpath ${sbpl(own)}))`).join("")})`;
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
    "; Desktop's own temporary folders, but for this launch's, and in that one not the text of this wall.",
    `(deny file-read* file-write* (regex ${sbplRegex(desktopTemp)}))`,
    `(deny network-outbound (remote unix-socket (regex ${sbplRegex(desktopTemp)})))`,
    ...ownTemp.flatMap(path => [`(allow file-read* file-write* (subpath ${sbpl(path)}))`, `(allow network-outbound (remote unix-socket (subpath ${sbpl(path)})))`]),
    ...controlRules,
    `(deny file-write* (literal ${sbpl(wallFile)}))`,
    "; Nor write where a program is started from by itself (shells, the login, launchd, git): it would run outside this wall.",
    `(deny file-write*${unwritten.map(path => ` (subpath ${sbpl(path)})`).join("")})`,
    ...writtenInStartPlaces(plan).map(path => `(allow file-write* (literal ${sbpl(path)}))`),
    // A project that lies in such a place is written all the same. What is closed in it still follows.
    ...(unwritten.some(place => inside(canonicalPath(plan.cwd), place)) ? [`(allow file-write* (subpath ${sbpl(canonicalPath(plan.cwd))}))`] : []),
    // Before the paths, so that a chat's own folder given back below stays whole, whatever its files are called.
    "; Other apps' private data, wherever it lies: sandboxed apps by the start of their name, and web sessions (privatePlaces.ts).",
    ...PRIVATE_MAC_PATTERNS.map(({ folder, path }) => sbplRegex(`^${regexText(join(home, folder))}/${path}`))
      .flatMap(regex => [`(deny file-read* file-write* (regex ${regex}))`, `(deny network-outbound (remote unix-socket (regex ${regex})))`]),
    ...grouped.rules,
    "; AgenC Desktop: an outside agent may not read or write these. A chat's own folder in one of them is given back right",
    "; after it (the later rule wins), so what is denied inside that folder still follows.",
    ...denied.filter(path => !appPlaces.has(path) || grouped.rest.includes(path)).flatMap(path => [`(deny file-read* file-write* (subpath ${sbpl(path)}))`,
      ...back.filter(({ place }) => place === path).flatMap(({ place, folder, written }) => [
        `(allow file-read* (subpath ${sbpl(folder)}))`,
        ...(written === null ? [] : [`(allow file-write* (subpath ${sbpl(written)}))`]),
        // The folders above it as names only (no listing), which looking up a path needs.
        `(allow file-read-metadata${foldersAbove(place, folder).map(above => ` (literal ${sbpl(above)})`).join("")})`,
      ])]),
    // Without this a walled program that may write there gives a denied folder another path (Core's sandbox has the same
    // rule). An app's web sessions have no path of their own above: its folder under Application Support stays in place, and
    // so does each IDE's, there and in Caches.
    "; Nor rename or remove a folder that holds one of them, which would give what is in it a path no rule names.",
    `(deny file-write-unlink${foldersHolding([wallFile, ...unwritten]).concat(holding).filter((folder, at, all) => all.indexOf(folder) === at)
      .map(folder => ` (literal ${sbpl(folder)})`).join("")})`,
    ...["Application Support/[^/]+", `Application Support/${MAC_PRODUCTS}`, `Caches/${MAC_PRODUCTS}`, "Caches/(JetBrains|Google)"]
      .map(name => `(deny file-write-unlink (regex ${sbplRegex(`^${regexText(join(home, "Library"))}/${name}$`)}))`),
    // What is private by its name is so where it lies, so the folders around it stay there too, whatever they are called.
    "; Nor a folder further down in Application Support, but for this chat's own and those of developer tools (privatePlaces.ts).",
    `(deny file-write-unlink ${wholeFolders([support, join(home, "Library", "HTTPStorages")], [...MAC_TOOL_FOLDERS.map(name => join(support, name)), ...ownThere])})`,
    // Operations of their own, not part of reading or writing; asked for by name so that a macOS without one still starts.
    "; Nor link to a closed file, or copy it or a folder that holds one without reading it (copy-on-write).",
    ...["file-link", "file-clone"].flatMap(operation => {
      const places = [...denied.map(path => `(subpath ${sbpl(path)})`), ...holding.map(folder => `(literal ${sbpl(folder)})`)];
      // A hundred at a time: one rule takes a limited length of paths.
      return Array.from({ length: Math.ceil(places.length / 100) }, (_, part) =>
        `(if (defined? '${operation}) (deny ${operation} ${places.slice(part * 100, (part + 1) * 100).join("\n  ")}))`);
    }),
    "; Nor a whole folder of an app at once. Its files one by one, and a folder copied file by file, as before.",
    ...["file-link", "file-clone"].map(operation =>
      `(if (defined? '${operation}) (deny ${operation} ${wholeFolders([...new Set(PRIVATE_MAC_PATTERNS.map(({ folder }) => join(home, folder)))], ownThere)}))`),
    // A file rule does not stop connect(): a socket inside a denied folder still answered a walled program (measured on
    // macOS 27.2). Core's daemon in ~/.agenc takes any program of the same user as its owner, the wallet's is here too.
    "; Nor connect to a socket in any of them: the wallet's, Core's daemon, an agent of the person's (gpg, Docker).",
    ...denied.flatMap(path => [`(deny network-outbound (remote unix-socket (subpath ${sbpl(path)})))`,
      ...back.filter(({ place }) => place === path).map(({ folder }) => `(allow network-outbound (remote unix-socket (subpath ${sbpl(folder)})))`)]),
    // SSH_AUTH_SOCK is dropped from the environment, but launchd's ssh agent socket is found by its folder's name. A tmux
    // server of the person's runs any command it is sent, outside this wall; the agent's own goes in its private folder.
    "; Nor the person's ssh agent, or a tmux server of theirs, which runs what it is sent outside this wall.",
    `(deny network-outbound (remote unix-socket (regex #"^/private/var/run/com\\.apple\\.launchd\\.[^/]+/Listeners$")))`,
    `(deny network-outbound (remote unix-socket (subpath ${sbpl(canonicalPath(personTmuxDir(plan.uid)))})))`,
    "; Nor another server that does, by its usual name, nor a container engine or virtual machines, which reach every folder.",
    `(deny network-outbound (remote unix-socket (regex ${sbplRegex(macServerSockets(temp, plan.uid, plan.harness))})))`,
    ...MAC_ENGINE_SOCKETS.map(socket => `(deny network-outbound (remote unix-socket (literal ${sbpl(socket)})))`),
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
      ...plan.privateHome.installLocks.map(pattern => `(allow file-read* file-write* (regex ${sbplRegex(pattern)}))`),
    ] : []),
    // On 2026-11-18 the kit's passphrase dialog (osascript's display dialog) opened from a chat while the person typed
    // elsewhere and caught what they typed. A program that can reach the window server can always do that.
    "; No window and no dialog: the window server (its own windows, dialogs and key events), the system's alerts",
    "; (CFUserNotification, which can carry a password field) and Touch ID or password sheets are out of reach.",
    `(deny mach-lookup ${MACOS_DIALOG_SERVICES.map(name => `(global-name ${sbpl(name)})`).join(" ")})`,
    // macOS counts a program Desktop starts as Desktop: a microphone the person allowed for Desktop's voice input would be
    // the agent's too. (On Linux the wall has no sound devices and no cameras.)
    "; No microphone and no camera, whatever the person allowed Desktop itself.",
    ...["device-microphone", "device-camera"].map(operation => `(if (defined? '${operation}) (deny ${operation}))`),
    // Other apps' preferences are written by a service of the system, which asks for this right or for writing the file.
    ...(projectOnly ? ["; Nor other apps' preferences, in a wall that keeps its writes in the project.",
      "(if (defined? 'user-preference-write) (deny user-preference-write))"] : []),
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
    // What other programs were started with (KERN_PROCARGS2) stays theirs: provider keys are in the environment of Core's
    // daemon. macOS gives it out when either of the two is allowed, so both are closed (measured on macOS 27.2). The
    // wall's own programs still see each other, as on Linux, where the wall has a /proc of its own.
    "; Not what other programs were started with.",
    '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    "(deny process-info-pidinfo)",
    "(allow process-info-pidinfo (target self) (target same-sandbox))",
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
