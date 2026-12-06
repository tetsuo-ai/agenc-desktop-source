/**
 * What a walled agent's command prints when Desktop's wall stopped it from opening a window or starting another app
 * (macOS, measured on 27.2; Linux, measured on Ubuntu 26.04 on 2026-11-20), and the plain words a chat shows for it.
 * The kit's wallet passphrase prompt is such a window: in a Desktop chat it can no longer open (product decision,
 * 2026-11-19), and the kit itself only says that its "macOS secure prompt failed", or on Linux, where it opens zenity
 * or kdialog only when it sees a display, that it "needs a trusted local hidden prompt".
 */

export const WALL_STOPPED_WINDOW =
  "Desktop stopped a window this agent tried to open. Agents in Desktop cannot open windows or dialogs, so nothing " +
  "in a chat can ask for your password. To unlock the wallet or answer a password prompt, run that command in your own Terminal.";

export const WALL_STOPPED_APP =
  "Desktop stopped this agent from starting another app. Agents in Desktop cannot open apps or web pages outside the " +
  "chat. A link it writes here opens in Desktop's own browser.";

export const WALL_STOPPED_SERVICE =
  "Desktop stopped this agent from using a service outside its wall, such as Docker or the computer's own system " +
  "services, which can ask for your password or run programs for it. To use one, run that command in your own Terminal.";

/**
 * osascript's own error with no window server (-1713), the kit's prompt failures, an authorization refused without
 * a prompt (-60005, which osascript words as a wrong password), and LaunchServices refusing to open (-54). On Linux:
 * a program with no display (GTK, Xlib, Tk, Qt, Chromium and Electron say it each their way), sudo and pkexec, which
 * cannot gain privileges in the wall and so ask no one, the person's service manager out of reach (systemd-run --user,
 * systemctl --user), a browser that cannot start its own sandbox there, a snap app; and Docker or the system bus.
 */
const WINDOW_STOPPED = new RegExp([
  /No user interaction allowed\. \(-1713\)|macOS secure prompt failed|secure prompt is unavailable in this GUI session|needs a trusted local hidden prompt|administrator user name or password was incorrect\. \(-60005\)/.source,
  /(?:[Ff]ailed to open|[Cc]annot open|[Uu]nable to open|[Cc]an't open) display|no display name and no \$DISPLAY environment variable/.source,
  /could not connect to display|Missing X server or \$DISPLAY/.source,
  /The "no new privileges" flag is set, which prevents sudo from running as root|pkexec must be setuid root/.source,
].join("|"));
const APP_STOPPED = new RegExp([
  /_LSOpenURLsWith\w*\(\) failed[^\n]*error -54/.source,
  /Failed to connect to user scope bus via local transport|The SUID sandbox helper binary was found, but is not configured correctly/.source,
  /cannot run snap applications/.source,
].join("|"));
const SERVICE_STOPPED = /Cannot connect to the Docker daemon at unix:\/\/\/var\/run\/docker\.sock|Failed to connect to (?:system scope )?bus(?: via local transport)?: No such file or directory/;

/** The words to show for a command's output, when the wall stopped it; null otherwise. */
export function wallNotice(output: string): { readonly kind: "window" | "app" | "service"; readonly text: string } | null {
  if (WINDOW_STOPPED.test(output)) return { kind: "window", text: WALL_STOPPED_WINDOW };
  if (APP_STOPPED.test(output)) return { kind: "app", text: WALL_STOPPED_APP };
  if (SERVICE_STOPPED.test(output)) return { kind: "service", text: WALL_STOPPED_SERVICE };
  return null;
}
