/**
 * The command line, environment and working directory this process started
 * with, taken before any other module of the main process runs (index.ts
 * imports this module first). The main process changes its own environment
 * later (AGENC_HOME for a packaged copy, a warning switch), so reading
 * process.env at relaunch time would not give back what the process got.
 *
 * A relaunch into an installed update starts the new version with exactly
 * this. A copy started on its own profile (--user-data-dir, AGENC_HOME,
 * --use-mock-keychain) must come back on that profile, never on the default
 * one: relaunching through Launch Services would drop all three.
 */
export interface LaunchSnapshot {
  /** process.argv as started: the executable, then its arguments. */
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/**
 * Set by Electron's own startup code in every main process, before any app
 * code runs (as the text "undefined" on macOS), and set again by the next
 * process. It never came from whoever started the app, so it is not passed on.
 */
const ELECTRON_OWN_ENVIRONMENT = new Set(["ORIGINAL_XDG_CURRENT_DESKTOP"]);

declare const __ARC_PINS__: object | null;
declare const __MESSAGES_RELEASE__: boolean;
const privateMessages = typeof __ARC_PINS__ !== "undefined" && !!__ARC_PINS__ &&
  !(typeof __MESSAGES_RELEASE__ !== "undefined" && __MESSAGES_RELEASE__);
declare const __AGENC_TEST_CDP__: boolean;
const testCdp = typeof __AGENC_TEST_CDP__ !== "undefined" && __AGENC_TEST_CDP__;

/** Chromium accepts single-dash switches and, on Windows, slash switches. */
export function isDebugSwitch(arg: string): boolean {
  return /^(?:--?|\/)remote-debugging(?:[-=]|$)/i.test(arg);
}

/**
 * What an installed app does not start with, besides the debug switches: another program in the place of one of Chromium's
 * own or around it, a record of what its processes do or send, an extension.
 */
const REFUSED_SWITCHES = ["remote-debugging-port", "remote-debugging-pipe",
  "browser-subprocess-path", "gpu-launcher", "ppapi-plugin-launcher", "renderer-cmd-prefix", "utility-cmd-prefix", "zygote-cmd-prefix",
  "log-net-log", "ssl-key-log-file", "trace-startup", "load-extension"];

/** V8's own settings change what the program does. More memory is the one a person may ask for. */
const memoryOnly = (arg: string): boolean => /^--?js-flags=\s*(?:--?max[-_](?:old|semi)[-_]space[-_]size=\d+\s*)+$/i.test(arg);

/** Apply the installed restrictions to a private Messages pilot even before packaging. */
export function refusedSwitch(packaged: boolean, args: readonly string[], hasSwitch: (name: string) => boolean): string | null {
  if (!privateMessages && (!packaged || testCdp)) return null;
  if (privateMessages) {
    for (const name of ["no-sandbox", "disable-web-security"]) {
      if (hasSwitch(name) || args.some(arg => arg.replace(/^(?:--?|\/)|=.*$/gs, "").toLowerCase() === name)) return name;
    }
  }
  // A Messages test copy needs Chromium's CDP transport only. Keep the
  // other installed restrictions even when the owner drives that copy.
  const cdp = (name: string) => testCdp && /^remote-debugging-(port|pipe|address)$/i.test(name);
  const given = args.find(arg => (isDebugSwitch(arg) && !cdp(arg.replace(/^(?:--?|\/)|=.*$/gs, ""))) ||
    (/^(?:--?|\/)js-flags(?:=|$)/i.test(arg) && !memoryOnly(arg)));
  return given?.replace(/^(?:--?|\/)|=.*$/gs, "") ?? REFUSED_SWITCHES.find(name => !cdp(name) && hasSwitch(name)) ?? null;
}

export function rejectsDebugLaunch(packaged: boolean, args: readonly string[], hasSwitch: (name: string) => boolean): boolean {
  return refusedSwitch(packaged, args, hasSwitch) !== null;
}

/** Electron knows an installed app by the name of its program. One that runs from an app.asar is installed under any name. */
export function runsUnderAnotherName(packaged: boolean, appPath: string): boolean {
  return !packaged && /\.asar$/i.test(appPath);
}

/** Variables an installed app drops at start: Chromium would record its connections, and programs it opens would start as Node. */
export const DROPPED_ENVIRONMENT: readonly string[] = ["SSLKEYLOGFILE", "ELECTRON_RUN_AS_NODE"];

export function relaunchArgs(args: readonly string[]): string[] {
  // A contact belongs to this visit only. Update helpers can persist the launch.
  args = args.filter(arg => !/^agenc:/i.test(arg));
  if (testCdp) return [...args];
  return args.filter((arg, index) => !isDebugSwitch(arg) && !(index > 0 &&
    /^(?:--?|\/)remote-debugging-(port|address|targets)$/i.test(args[index - 1]!) && !/^[-/]/.test(arg)));
}

export function captureLaunchSnapshot(
  argv: readonly string[] = process.argv,
  env: NodeJS.ProcessEnv = process.env,
  cwd: () => string = () => process.cwd(),
): LaunchSnapshot {
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string" && !ELECTRON_OWN_ENVIRONMENT.has(key)) copy[key] = value;
  }
  let directory = "/";
  try { directory = cwd(); } catch { /* A deleted working directory: relaunch from the root. */ }
  return Object.freeze({ argv: Object.freeze([...argv.slice(0, 1), ...relaunchArgs(argv.slice(1))]), env: Object.freeze(copy), cwd: directory });
}

export const LAUNCH_PARENT_PID = process.ppid;
export const LAUNCH_SNAPSHOT: LaunchSnapshot = captureLaunchSnapshot();
