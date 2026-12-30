/** Headless ARC. Only the signed program's two pinned files. No service URL or credential in MCP. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import pins from "../../../../../packaging/messages-helper.json";
import { start, type Session, type Setup } from "../../../messages/process.js";
import { isReservedName } from "../../../messages/reserved.js";
import type { BotPaths } from "../contract.js";
import { privateFolder } from "../paths.js";
import { programFile } from "../programs.js";
import { readCreated, readWhole, writeWhole } from "../store/lines.js";

export class Refused extends Error {}
export class ContactChanged extends Refused {
  constructor() { super("The contact or account changed. Check the contact again."); }
}
export class NewIdentity extends ContactChanged {
  constructor(readonly safety: string) { super(); }
}
export function check(value: unknown, why = "The contact or connection changed. Nothing more will be shared."): asserts value {
  if (!value) throw new Refused(why);
}
export const user = z.string().regex(/^[a-z_][a-z0-9_-]{2,31}$/).refine(name => !isReservedName(name));
export const account = z.string().regex(/^a_[a-zA-Z0-9_-]{22}$/);
const token = z.string().regex(/^[\w-]{43}$/);
const identity = z.object({ local: token, login: token }).strict();
const owner = z.object({ id: account, login_name: user, is_removed: z.literal(false) });
export const safetyNumber = z.string().regex(/^[0-9 ]{12,256}$/).refine(n => n.replaceAll(" ", "").length >= 12);
const person = z.object({
  account, has_new_identity: z.boolean(),
  safety_number: safetyNumber,
});
const number = z.number().int().nonnegative().safe();
export const thread = z.object({ id: number, with: z.object({ person: account }).strict(), unread: number, waiting: number });
const channel = thread.extend({ state: z.string(), hold: z.union([z.string(), z.object({ new_identity: account }).strict()]).nullable() });
const current = thread.extend({ state: z.enum(["idle", "active"]), hold: z.null() });
const envelope = z.object({ chat: number, id: number, time: z.string().datetime() });
const content = z.object({
  account, differs: z.literal(false), status: z.enum(["received", "sent", "queued", "unsure", "sending"]),
  body: z.union([z.object({ text: z.string() }).strict(), z.object({ action: z.string() }).strict()]),
});
export type RelayLine = {
  id: number; time: string; mine: boolean; unread: boolean; text: string;
  state: z.infer<typeof content>["status"] | "unavailable"; placeholder?: true;
};

// Position and channel must be trusted even when a row has no displayable content.
// Never copy a failed delivery's diagnostics, an unknown account's text or a control event.
export async function fetchLines(relay: Relay, peer: string, chat: number, method: "unread" | "messages",
  limit: number, before?: number): Promise<RelayLine[]> {
  const raw = z.array(z.unknown()).max(limit).parse(await relay.session.call(method,
    { chat, limit, ...(before !== undefined && { before }) }));
  let last = -1;
  return raw.map(value => {
    const row = envelope.parse(value);
    const { id, time } = row;
    check(row.chat === chat && id > last && (before === undefined || id < before));
    last = id;
    const parsed = content.safeParse(value);
    const mine = (value as { account?: unknown }).account === relay.me;
    const unread = !mine && method === "unread";
    if (!parsed.success || (!mine && (parsed.data.account !== peer || parsed.data.status !== "received")))
      return { id, time, mine, unread, state: "unavailable", placeholder: true, text: "[Message unavailable]" };
    const { body, status: state } = parsed.data;
    const text = "action" in body ? "* " + body.action : body.text;
    return { id, time, mine, unread, text, state };
  });
}
export type Files = Pick<Setup, "path" | "pins">;
export function packaged(): Files | undefined {
  const path = join(dirname(programFile()), "agenc-messages");
  if (process.platform !== "linux" || process.arch !== "x64" || !pins.ship || !existsSync(join(path, "arc"))) return;
  const entry = pins.unsigned["linux-x64"];
  return { path, pins: { arc: entry.buildSha256, descriptor: entry.descriptorSha256 } };
}

export class Relay {
  constructor(readonly session: Session, readonly me: string, readonly name: string, readonly secrets: readonly string[]) {}

  async find(name: string) {
    const { account: id } = z.object({ account }).parse(await this.session.call("find_person", { nickname: user.parse(name) }));
    if (id === this.me || z.object({ account }).parse(await this.session.call("look_up", { account: id })).account !== id) throw new ContactChanged();
    return id;
  }

  async open(id: string) {
    return z.object({ chat: number }).parse(await this.session.call("open_chat", { person: id })).chat;
  }

  private async identity(id: string) {
    const p = person.parse(await this.session.call("person", { account: id }));
    if (p.account !== id) throw new ContactChanged();
    return p;
  }

  private async identityRow(id: string, chat: number, expected: string) {
    const row = channel.parse(await this.session.call("chat", { chat }));
    if (row.id !== chat || row.with.person !== id || (typeof row.hold === "object" && row.hold && row.hold.new_identity !== id))
      throw new ContactChanged();
    const p = await this.identity(id);
    if (!p.has_new_identity || p.safety_number !== expected) throw new ContactChanged();
    return row;
  }

  // Only our own still-queued rows under this exact identity hold may be cancelled.
  // Never delete sent, uncertain or in-flight messages to make a count come out right.
  async queuedForChange(id: string, chat: number, expected: string): Promise<number[]> {
    const row = await this.identityRow(id, chat, expected);
    if (!row.waiting) return [];
    check(typeof row.hold === "object" && row.hold?.new_identity === id,
      "A message is still in progress. Wait for it before changing the identity.");
    const queued: number[] = [];
    let before: number | undefined;
    for (let pages = 0; pages < 25; ++pages) {
      const part = await fetchLines(this, id, chat, "messages", 81, before);
      for (const line of part) if (line.mine && line.state === "queued") queued.push(line.id);
      if (queued.length >= row.waiting || part.length < 81) break;
      before = part[0]!.id;
    }
    check(queued.length === row.waiting, "Some messages are still in progress. Check the conversation again.");
    return queued;
  }

  // ARC releases queued sends on acceptance. Bind the cancellation to the
  // exact queue shown in the question, then reread the chat before accepting.
  async acceptNew(id: string, chat: number, expected: string, authorize: () => void,
    matches: (ids: number[]) => boolean): Promise<number> {
    const queued = await this.queuedForChange(id, chat, expected);
    check(matches(queued), "The queue changed. Ask again before accepting this identity.");
    for (const message of queued) {
      authorize();
      await this.session.call("delete_message", { message });
    }
    if (queued.length) {
      const row = await this.identityRow(id, chat, expected);
      check(row.waiting === 0, "Messages are still queued. Keep this conversation stopped and check again.");
    }
    authorize();
    await this.session.call("accept_identity", { account: id });
    return queued.length;
  }

  async confirm(id: string, chat: number, onReady?: (waiting: number) => void) {
    // A cold helper can connect before replay and the first channel handshake.
    // Wait only on status reads. Never repeat an open or a send.
    for (let i = 0; ; i++) {
      const row = channel.parse(await this.session.call("chat", { chat }));
      if (row.id !== chat || row.with.person !== id) throw new ContactChanged();
      if (row.hold && typeof row.hold === "object") {
        if (row.hold.new_identity !== id) throw new ContactChanged();
        const p = await this.identity(id);
        if (!p.has_new_identity) throw new ContactChanged();
        throw new NewIdentity(p.safety_number);
      }
      if (current.safeParse(row).success) { onReady?.(row.waiting); break; }
      check(i < 12 && row.state !== "frozen" && (row.hold === null || row.hold === "catching-up" || row.hold === "nobody-there"),
        "This conversation isn't ready. Check again in a moment.");
      await pause(150);
    }
    const p = await this.identity(id);
    if (p.has_new_identity) throw new NewIdentity(p.safety_number);
    const status = z.object({ status: z.string(), has_chats: z.boolean().optional() }).parse(await this.session.call("status"));
    check(status.status === "online" && status.has_chats === true, "Messages is not ready. Check again in a moment.");
    return p.safety_number;
  }

  private replayed = false;
  async inbox() {
    // Authentication can finish before ARC replays offline deliveries. Wait once
    // even if the previous snapshot already had unread requests.
    if (!this.replayed) await pause(1800);
    this.replayed = true;
    const chats = z.array(z.unknown()).parse(await this.session.call("chats"));
    const names = z.record(z.string(), z.unknown()).parse(await this.session.call("nicknames"));
    return chats.slice(0, 2000).flatMap(raw => {
      const c = thread.safeParse(raw);
      if (!c.success || !c.data.unread || c.data.with.person === this.me) return [];
      const name = user.safeParse(names[c.data.with.person]);
      return name.success ? [{ name: name.data, peer: c.data.with.person, chat: c.data.id, unread: c.data.unread }] : [];
    });
  }

  async page(id: string, chat: number) {
    let waiting = await fetchLines(this, id, chat, "unread", 40);
    const messages = await fetchLines(this, id, chat, "messages", 40);
    // A reply may land between the two snapshots. Recheck membership once
    // for a newer incoming row on a short page. Full pages use the chat count.
    const last = waiting.at(-1)?.id ?? -1;
    if (messages.length < 40 && messages.some(m => !m.mine && m.id > last))
      waiting = await fetchLines(this, id, chat, "unread", 40);
    const ids = new Set(waiting.filter(x => !x.mine).map(x => x.id));
    return messages.map(x => ({ ...x, unread: !x.mine && ids.has(x.id) }));
  }

  async send(chat: number, text: string, queued: (message: number) => void) {
    const row = z.object({ message: number }).parse(await this.session.call("send", { chat, text }));
    queued(row.message);
    // A queued line must have time to reach the relay before stop() closes the helper.
    for (let i = 0; i < 16; i++) {
      await pause(150);
      const c = thread.parse(await this.session.call("chat", { chat }));
      if (c.id === chat && c.waiting === 0) return;
    }
    throw new Refused("Delivery pending");
  }
}

export type Connect = (create: string | undefined, signal: AbortSignal) => Promise<Relay>;
// The ARC profile survives updates. Check both the exact shipped bytes and
// the saved direct route before sending any account request to the relay.
export function checkRoute(files: Files, settings: unknown): void {
  const descriptor = readFileSync(join(files.path, "relay.txt"));
  const value = settings as { relay?: unknown; route?: unknown } | null;
  check(descriptor.length <= 32768 && createHash("sha256").update(descriptor).digest("hex") === files.pins.descriptor &&
    value?.route === "direct" && typeof value.relay === "string" && value.relay.length <= 32768 &&
    value.relay.trim() === descriptor.toString("utf8").trim(),
    "The saved Messages server differs from this version. The profile was kept. Check the installed version.");
}
export function connectRelay(paths: BotPaths, files: Files): Connect {
  return async (create, signal) => {
    const root = privateFolder(join(privateFolder(paths.home), "messages"));
    const saved = join(root, "account.json");
    const setup: Setup = { ...files, home: join(root, "profiles"), directAllowed: () => true };
    const made = existsSync(join(setup.home, "inbox", "key"));
    // A passive unread check must not start setting up an account.
    check(made || create, "Choose a Messages name first.");
    const key = join(privateFolder(join(paths.home, "secret")), "messages.key");
    const prior = readWhole<unknown>(saved);
    const existing = prior === null ? null : owner.parse(prior);
    if (existing) check(made && (!create || create === existing.login_name));
    const before = readCreated(key);
    if (before === undefined) {
      check(!made && !existing && create, "Choose a Messages name first.");
      const secret = () => randomBytes(32).toString("base64url");
      writeWhole(key, JSON.stringify({ local: secret(), login: secret() }), "create");
    }
    const keys = identity.parse(JSON.parse(readCreated(key)!));
    const s = await start(setup, keys.local, !made, signal, () => {}, "direct");
    try {
      checkRoute(files, await s.call("settings"));
      let raw = await s.call("account");
      if (raw === null) {
        check(!existing && create, "Choose a Messages name first.");
        await s.call("set_retention", { retention: { days: 7 } });
        await s.call("create_account", { credentials: { name: user.parse(create), password: keys.login }, device_name: "Grok Bot" });
        raw = await s.call("account");
      }
      const me = owner.parse(raw);
      check((!existing || (me.id === existing.id && me.login_name === existing.login_name)) &&
        (!create || me.login_name === create), "This bot already has a different Messages account.");
      if (!existing) writeWhole(saved, JSON.stringify(me));
      // Leave space between helper starts, even across restarts. Never retry a send.
      const clock = join(root, "last-connect.json");
      const priorConnect = number.nullable().parse(readWhole(clock));
      const delay = priorConnect === null ? 0 : Math.min(1600, priorConnect + 1600 - Date.now());
      if (delay > 0) await pause(delay, undefined, { signal });
      signal.throwIfAborted();
      writeWhole(clock, JSON.stringify(Date.now()));
      await s.call("connect");
      const hasName = async () => z.object({ nicknames: z.array(z.string()) })
        .parse(await s.call("account_settings")).nicknames.includes(me.login_name);
      if (create && !await hasName()) {
        try { await s.call("change_account_setting", { setting: { reserve_nickname: create } }); } catch { /* read back */ }
        check(await hasName(), "Account saved. Its public name could not be confirmed.");
      }
      return new Relay(s, me.id, me.login_name, [keys.local, keys.login]);
    } catch (e) { s.stop(); throw e; }
  };
}
