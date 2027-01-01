import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { App } from "electron";
import { contactAddress, parseContactLink } from "../shared/contactLink.js";

// Before ready there is no shell or Messages host. Keep one validated address
// or a nameless failure, never an arbitrary URL or a list of callbacks.
export function contactLaunch(app: App, platform: NodeJS.Platform, argv: readonly string[]) {
  let waiting: string | null | undefined;
  let receive: ((contact: string | null) => void) | undefined;
  function accept(url: string) {
    const parts = parseContactLink(url);
    const contact = parts ? contactAddress(parts) : null;
    if (receive) receive(contact);
    else waiting = contact;
  }
  function second(args: readonly string[]) {
    if (platform !== "linux" && platform !== "win32") return false;
    for (let i = args.length - 1; i > 0; i--) {
      const arg = args[i]!;
      if (!/^agenc:/i.test(arg)) continue;
      accept(arg);
      return true;
    }
    return false;
  }
  if (platform === "darwin") app.on("open-url", (event, url) => {
    if (!/^agenc:/i.test(url)) return;
    event.preventDefault();
    accept(url);
  });
  const initial = second(argv);
  return {
    initial, second,
    ready(open: (contact: string | null) => void) {
      receive = open;
      if (waiting !== undefined) open(waiting);
      waiting = undefined;
    },
  };
}

declare const __AGENC_TEST_CDP__: boolean;
declare const __MESSAGES_TEST_COPY__: boolean;

// NSIS puts the uninstaller next to the executable. An unpacked build also
// reports isPackaged, but must never take over an installed handler.
export function registerContactProtocol(app: Pick<App, "isPackaged" | "setAsDefaultProtocolClient">,
    platform: NodeJS.Platform, installed = platform === "win32" && existsSync(join(dirname(process.execPath), "Uninstall AgenC.exe"))) {
  if (platform !== "win32" || !app.isPackaged || !installed ||
      (typeof __AGENC_TEST_CDP__ !== "undefined" && __AGENC_TEST_CDP__) ||
      (typeof __MESSAGES_TEST_COPY__ !== "undefined" && __MESSAGES_TEST_COPY__)) return;
  try { app.setAsDefaultProtocolClient("agenc", process.execPath, ["--"]); }
  catch { /* A read-only registry must not prevent startup. */ }
}
