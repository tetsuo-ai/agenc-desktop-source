import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { knownRoute, SafeError, type Route, type Session, type Setup } from "./process.js";

export type Onion = { name: string; port: number };
export type InboxSetup = Setup & { route(form?: boolean): Route | Promise<Route>; ended?(): void };
type Relay = { text?: string; previous?: string; onion?: Onion };
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

// Adding the onion pair changes the release pin. Keep the directory that
// holds the existing profile, including its lock and deletion markers. Never
// search other profiles, or use an unpinned file to choose a destination.
export function readRelay(path: string, pin: string): Relay {
  try {
    const fd = openSync(join(path,"relay.txt"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.size > 4096 || file.mode & 0o022) return {};
      const text = readFileSync(fd,"utf8");
      if (digest(text) !== pin) return {};
      const lines = text.split("\n");
      const endpoint = /^onion-endpoint=([a-z2-7]{56}\.onion):([1-9]\d{0,4})$/.exec(lines[5]);
      const tls = /^onion-tls-spki-sha256=([\w-]{43})$/.exec(lines[6])?.[1];
      if (lines.length !== 8 || !lines[4].startsWith("dns-tls-spki-sha256=") ||
          !lines[7].startsWith("account-service-public-key=") || !endpoint || +endpoint[2] > 65535 ||
          !tls || Buffer.from(tls,"base64url").toString("base64url") !== tls ||
          lines.filter(line => line.startsWith("onion-")).length !== 2) return { text };
      lines.splice(5,2);
      return { text, previous:digest(lines.join("\n")), onion:{ name:endpoint[1], port:+endpoint[2] } };
    } finally { closeSync(fd); }
  } catch { return {}; }
}

// ARC opens offline. change_settings persists both fields together, before
// any account operation, automatic reconnect or queued send can run.
export async function checkRoute(session: Pick<Session,"call">, setup: Setup, route: Route, creating: boolean) {
  const wrong = () => new SafeError("The Messages profile does not match the selected connection.");
  const read = async () => {
    const value = await session.call("settings") as { relay?: unknown; route?: unknown; nickname?: string; real_name?: string };
    if (typeof value?.relay !== "string" || value.relay.length > 4096 || !knownRoute(value.route)) throw wrong();
    return { ...value, pin: digest(value.relay.replace(/\n$/, "")) };
  };
  const settings = await read();
  if (settings.pin === setup.pins.descriptor && settings.route === route) return;
  if (creating || !knownRoute(route) ||
      (settings.pin !== setup.pins.descriptor && settings.pin !== setup.previous)) throw wrong();
  const relay = setup.relay ?? settings.relay;
  if (typeof relay !== "string" || digest(relay.replace(/\n$/, "")) !== setup.pins.descriptor) throw wrong();
  await session.call("change_settings", { settings: {
    relay, route, nickname: settings.nickname, real_name: settings.real_name,
  } });
  const result = await read();
  if (result.pin !== setup.pins.descriptor || result.route !== route) throw wrong();
}
