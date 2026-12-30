import { briefBytes, quotedBytes, resultBytes } from "./agentContext.js";
import { agentText, shared, type MessageAccess, type MessageIdentity, type MessageResult } from "./agentTools.js";
import { advance, burst, delayMs, reserveReads, through, type UsageStore } from "./agentUsage.js";

// The inbox checks the account and contact again on every page. An absent
// body means the row is unavailable for sharing, not an empty message.
type Row = { id: number; mine: boolean; time: string; text?: string; readLong?: boolean };
type Page = (before?: number) => Promise<Row[]>;

export const readNotice = "A longer message was left out and the person has read it in Messages.";
export const heldBack = "One message was held back. The person can read it in Messages.";
export const longMessage = "The newest message is too long to share here. The person can read it in Messages.";
export const tooLongForPreview = (text: string) => Buffer.byteLength(text) > 1200 || text.split("\n").length > 12;

// ARC pages from the newest end, in the order of the relay. A message gets its
// number when this device saves it, so one of ours that had to wait can stand
// behind later ones of the contact. Only the contact's own messages tell where
// the unread part begins. Find the oldest unshared one before advancing the
// cursor. Keep at most a minute's worth of bodies.
async function waiting(page: Page, cursor: number, read: NonNullable<MessageAccess["read"]>, readThrough: number) {
  let before: number | undefined, count = 0;
  let rows: Row[] = [];
  const seen = new Set<number>();
  // Both searches share one allowance. A poll that ends on the first
  // page without a new line is free.
  read.pagesLeft ??= 25;
  for (;;) {
    if (!read.pagesLeft) return;
    const recent = await page(before);
    for (const { id } of recent) {
      if (seen.has(id)) throw Error("A message came twice.");
      seen.add(id);
    }
    const theirs = recent.filter(row => !row.mine);
    const part = theirs.filter(row => row.id > cursor);
    const complete = recent.length < 40 || (theirs.length ? part.length < theirs.length : recent[0].id <= cursor);
    if (before === undefined && complete && !part.length) return { rows, count };
    read.pagesLeft--;
    count += part.length;
    // Keep the positions of withheld rows for the second check. Only
    // shareable bodies take a slot. The inbox bounds the source at 16 KiB.
    const candidates = part.concat(rows).sort((a, b) => a.id - b.id);
    rows = [];
    let slots = burst;
    for (const row of candidates) {
      // Only omit a line that cannot fit even in a fresh receive.
      if (row.text && row.id <= readThrough && quotedBytes(row.text) > resultBytes) {
        rows.push({ ...row, text: undefined, readLong: true });
        continue;
      }
      if (!row.text || !agentText(row.text, true, 16_384)) {
        rows.push({ ...row, text: undefined });
        continue;
      }
      rows.push(row);
      if (--slots === 0) break;
    }
    if (complete) break;
    before = recent[0].id;
  }
  return { rows, count };
}

// Only for an existing grant. The initial approval is always for one
// exact preview. No cursor moves until the selected messages still match.
export async function receivePage(store: UsageStore, pin: MessageIdentity, access: MessageAccess,
    page: Page, review: (text: string, time: string) => Promise<boolean>, current: () => boolean,
    readThrough: number): Promise<MessageResult> {
  const { peer, chat } = pin;
  const read = access.read!;
  read.hold = undefined;
  const idle = !!read.idle;
  const cursor = Math.max(access.cursor ?? -1, through(store, peer, chat));
  const declined = { status: "declined" } as const;
  const backlog = (): MessageResult => {
    if (idle) read.hold = "backlog";
    return { status: "declined", reason: "Ask the person to check this conversation in Messages. Too many messages are waiting." };
  };
  const first = await waiting(page, cursor, read, readThrough);
  if (!current()) return declined;
  if (!first) return backlog();
  const { rows, count } = first;
  if (!count) {
    if (read.pagesLeft! < 2) return { status: "empty" };
    access.wait("empty");
    return declined;
  }

  let room = idle ? briefBytes : resultBytes;
  let budget = read.remaining;
  const lines: { cursor: number; text: string; time: string }[] = [];
  let omitted: number | undefined;
  let scanned = 0;
  for (; scanned < rows.length; scanned++) {
    const { id, text, time, readLong } = rows[scanned];
    if (!text) {
      if (readLong) omitted ??= id;
      // Reserve trailing withheld rows with the preceding shared line.
      if (lines.length) lines[lines.length - 1].cursor = id;
      continue;
    }
    const size = quotedBytes(text);
    if (size > room || size > budget) {
      // Finish a fitting reply before dealing with the next line.
      if (idle && lines.length) break;
      if (idle && size > briefBytes) read.hold = "long";
      else if (size > budget) read.hold = "bytes";
      if (!scanned) return { status: "declined", skipped: count,
        reason: "The next message needs the person to read it in Messages." };
      break;
    }
    lines.push({ cursor: id, text, time });
    room -= size;
    budget -= size;
  }

  if (lines.length) {
    const wait = delayMs(store, peer, true);
    if (wait && access.delay) { access.delay(wait); return declined; }
    if (!await review(lines[0].text, lines[0].time) || !current()) return declined;
  }
  const again = await waiting(page, cursor, read, readThrough);
  if (!current()) return declined;
  if (!again) return backlog();
  if (!rows.slice(0, scanned).every(({ id, time, text, readLong }, i) => {
    const row = again.rows[i];
    return row?.id === id && row.time === time && row.text === text && row.readLong === readLong;
  })) return declined;

  // The checked page can be newer than the unread count that woke us.
  read.more = again.count > scanned;
  if (!lines.length) {
    access.cursor = rows[scanned - 1].id;
    advance(store, peer, chat, access.cursor);
    if (omitted !== undefined) return { status: "empty", skipped: again.count, readNotice };
    return idle ? { status: "empty", skipped: again.count } :
      { status: "declined", skipped: again.count, reason: "Messages were held back. The person can read them in Messages." };
  }
  const saved = reserveReads(store, peer, chat, lines, idle);
  if (!saved.count) {
    if (saved.wait && access.delay) access.delay(saved.wait);
    else access.pause(saved.reason!);
    return declined;
  }
  if (!current()) return declined;
  if (saved.count < lines.length) {
    read.more = true;
    read.hold = undefined;
  }
  const texts = lines.slice(0, saved.count).map(l => l.text);
  access.cursor = lines[saved.count - 1].cursor;
  const notice = omitted !== undefined && omitted <= access.cursor ? readNotice : undefined;
  access.staged?.(access.cursor, texts, notice);
  return shared(texts, again.count - saved.count, notice);
}
