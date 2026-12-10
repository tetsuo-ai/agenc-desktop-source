/**
 * 0.1.29: a delivery the wallet looked at and could not read is warned about on the job's card, in a notification
 * and in Settings > Market's switch; the buyer's turn-down note is read back from the store for the ruling app.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { unreadableDeliveryWords, type JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveryReadWarning, UNREADABLE_ASKS_NOTE, UNREADABLE_AUTO_NOTE } from "../src/shared/deliveryUnread.js";
import { DeliveryReadWarning } from "../src/renderer/src/components/market/DeliveryUnread.js";
import { createMarketNotifier, unreadableNoticeBody } from "../src/main/market/marketNotices.js";
import { MARKET_ROWS, TURN_DOWN_UNREADABLE_NAME, TurnDownUnreadableRow } from "../src/renderer/src/components/market/MarketSettings.js";

const DEADLINE = Date.UTC(2026, 11, 9, 18, 30);
const job = (over: Partial<JobView> = {}): JobView => ({
  role: "buying", status: "delivered", autoApproveAt: DEADLINE, terms: undefined,
  deliveryRead: { state: "unreadable", checkedAt: 1, autoTurnDown: true }, ...over,
}) as unknown as JobView;

describe("the warning", () => {
  it("is the owner's words with the time it is paid by itself", () => {
    const words = deliveryReadWarning(job())!;
    expect(words).toBe(unreadableDeliveryWords(DEADLINE));
    expect(words).toMatch(/^This delivery can't be read\. Turn it down before .+ or it is paid automatically\.$/);
  });
  it("is said only for a definite unreadable delivery that still waits for its buyer", () => {
    expect(deliveryReadWarning(job({ deliveryRead: { state: "unknown", checkedAt: 1, autoTurnDown: true } }))).toBeNull();
    expect(deliveryReadWarning(job({ deliveryRead: { state: "readable", checkedAt: 1, autoTurnDown: true } }))).toBeNull();
    expect(deliveryReadWarning(job({ deliveryRead: undefined }))).toBeNull();
    expect(deliveryReadWarning(job({ status: "paid" }))).toBeNull();
    expect(deliveryReadWarning(job({ status: "in_review" }))).toBeNull();
    expect(deliveryReadWarning(job({ role: "working" }))).toBeNull();
    expect(deliveryReadWarning(job({ autoApproveAt: null }))).toBeNull();
  });
  it("is drawn on the job's card, with what Market does by itself only while the setting is on", () => {
    const on = renderToStaticMarkup(createElement(DeliveryReadWarning, { job: job() }));
    expect(on).toContain("This delivery can&#x27;t be read.");
    expect(on).toContain(UNREADABLE_AUTO_NOTE.replaceAll("'", "&#x27;").replaceAll(">", "&gt;"));
    const off = renderToStaticMarkup(createElement(DeliveryReadWarning, { job: job({ deliveryRead: { state: "unreadable", checkedAt: 1, autoTurnDown: false } }) }));
    expect(off).toContain("This delivery can&#x27;t be read.");
    expect(off).not.toContain("turns it down for you");
    expect(renderToStaticMarkup(createElement(DeliveryReadWarning, { job: job({ deliveryRead: { state: "unknown", checkedAt: 1, autoTurnDown: true } }) }))).toBe("");
  });
  it("says Desktop asks for changes first when the review time is too short for a turn-down, and not the turn-down", () => {
    const short = renderToStaticMarkup(createElement(DeliveryReadWarning, { job: job({ deliveryRead: { state: "unreadable", checkedAt: 1, autoTurnDown: false, asksChanges: true } }) }));
    expect(short).toContain(UNREADABLE_ASKS_NOTE.replaceAll("'", "&#x27;"));
    expect(short).not.toContain("turns it down for you");
    expect(UNREADABLE_ASKS_NOTE).not.toMatch(/\u2014|\breal\b/i);
  });
});

describe("the notification", () => {
  it("says the words, once, and opens the job", async () => {
    const show = vi.fn();
    const open = vi.fn();
    const historyFile = join(mkdtempSync(join(tmpdir(), "unreadable-")), "seen.json");
    const row = { id: "u1", agentId: "a", jobId: "job7", role: "buying" as const, event: "unreadable" as const, title: "Poem", dueAt: DEADLINE, stage: "new" as const };
    const notifier = createMarketNotifier({ port: { show }, call: vi.fn(), appFocused: () => false, openMarket: open, readInbox: async () => [row], historyFile, now: () => DEADLINE - 7 * 3_600_000 });
    await notifier.catchUp();
    await notifier.catchUp();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show.mock.calls[0]![1]).toBe(unreadableDeliveryWords(DEADLINE));
    show.mock.calls[0]![2]();
    expect(open).toHaveBeenCalledWith({ jobId: "job7", role: "buying" });
    notifier.dispose();
  });
  it("says the review time has ended once it has", () => {
    expect(unreadableNoticeBody(DEADLINE, DEADLINE + 1)).toContain("review time has ended");
    expect(unreadableNoticeBody(null, 0)).toContain("can't be read");
  });
});

describe("Settings > Market", () => {
  it("has the row, found by the settings search", () => {
    expect(MARKET_ROWS.turnDownUnreadable.name).toBe("Turn down deliveries that can't be read");
    expect(TURN_DOWN_UNREADABLE_NAME).toBe(MARKET_ROWS.turnDownUnreadable.name);
    const markup = renderToStaticMarkup(createElement(TurnDownUnreadableRow));
    expect(markup).toContain(`data-setting="${MARKET_ROWS.turnDownUnreadable.key}"`);
    expect(markup).toContain("Turn down deliveries that can&#x27;t be read");
    // The switch waits for the wallet's answer, so it never shows a guess.
    expect(markup).not.toContain('role="switch"');
  });
});
