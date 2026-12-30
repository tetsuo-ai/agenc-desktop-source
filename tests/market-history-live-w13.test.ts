// rt13-a bug 4 and rt12-a: an open wallet history kept what it read when it opened while Home moved
// on, and the same $1.27 read "Record rent" in history and "Collected the deposits" in Lately.
// An open history follows Home, says when it is still catching up, and names deposits as Lately does.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import type { HistoryRow } from "../src/vendor/agenc-wallet/money-operations.js";
import { MoneyHistory } from "../src/renderer/src/components/market/MoneyHistory.js";
import { measureInLook } from "./helpers/look-page";

const amount = (lamports: string) => ({ lamports, usdCents: Number(lamports) / 100000 });
const row = (kind: HistoryRow["kind"], delta: string): HistoryRow => ({ signature: "S".repeat(88), account: "A1", delta, payerFee: "0",
  failed: false, at: 1, externalSender: null, kind } as HistoryRow);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const draw = (props: Partial<Parameters<typeof MoneyHistory>[0]>) => text(renderToStaticMarkup(createElement(MoneyHistory,
  { rows: [], gaps: [], amount, onReceipt: () => {}, ...props })));

describe("the history's words (w13 2)", () => {
  it("names the deposits that came back as Lately does, not as record rent", () => {
    const shown = draw({ rows: [row("rent", "12700000")] });
    expect(shown).toContain("Deposits collected · Money in $1.27");
    expect(shown).not.toContain("Record rent");
  });
});

it("says when no money has moved yet, and not while it is still reading", () => {
  expect(draw({})).toContain("No money has moved yet.");
  expect(draw({ catchingUp: true })).not.toContain("No money has moved yet.");
  expect(draw({ rows: [row("rent", "12700000")] })).not.toContain("No money has moved yet.");
});

describe("a history that is behind Home (w13 1)", () => {
  it("says it is still catching up", () => {
    expect(draw({ rows: [row("deposit", "100")], catchingUp: true })).toContain("Still catching up.");
  });
  it("says nothing of the kind once it has caught up", () => {
    expect(draw({ rows: [row("deposit", "100")], catchingUp: false })).not.toContain("catching up");
  });
});

interface Live { readonly opened: string; readonly afterPoll: string; readonly afterHome: string; readonly reads: number; readonly idleReads: number; readonly stuckReads: number; readonly stillSays: boolean }
let live: Live;
beforeAll(async () => {
  const { light } = await measureInLook<Live>(`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { AccountHistory } from "./src/renderer/src/components/market/ConnectedJobPanels";
    window.measure = async () => {
      const wait = async f => { for (let i = 0; i < 300; i++) { if (f()) return; await new Promise(r => setTimeout(r, 20)); } throw Error("timeout: " + document.body.innerText.slice(-800)); };
      const row = (sig, kind, delta) => ({ signature: sig, account: "A1", delta, payerFee: "0", failed: false, at: 1, externalSender: null, kind });
      const state = { reads: 0, rows: [row("s1", "deposit", "5000000000")], catchingUp: true };
      window.agenc.marketCall = async (method) => {
        if (method !== "wallet.moneyHistory") return { ok: true, result: null };
        state.reads++;
        return { ok: true, result: { query: {}, next: null, rows: state.rows.slice(), gaps: [], catchingUp: state.catchingUp } };
      };
      const shown = () => document.querySelector('section[aria-label="Money history"]')?.innerText.replace(/\\s+/g, " ") ?? "";
      const root = createRoot(document.getElementById("root"));
      // Read again every 2 s here (the page waits 6 s at most); the app's own pace is 10 s since 0.1.20 D4.
      const render = seen => flushSync(() => root.render(<AccountHistory rate={100} network="sandbox" refresh={() => {}} seen={seen} behindEveryMs={2000} />));
      render("home-1");
      [...document.querySelectorAll("button")].find(b => b.textContent === "Read money history").click();
      await wait(() => shown().includes("Deposit"));
      const opened = shown();
      // The wallet catches up on its own: the open history reads again and drops the notice.
      state.rows = [row("s2", "job funding", "-57800000"), ...state.rows]; state.catchingUp = false;
      await wait(() => !shown().includes("catching up"));
      const afterPoll = shown();
      // Caught up, it reads nothing more while Home is still.
      const before = state.reads;
      await new Promise(r => setTimeout(r, 2600));
      const idleReads = state.reads - before;
      // Home moves (the deposits came back): the open history reads again with no click.
      state.rows = [row("s3", "rent", "12400000"), ...state.rows];
      render("home-2");
      await wait(() => shown().includes("Deposits collected"));
      const afterHome = shown();
      root.unmount();
      // A history that never catches up (a send the network never kept) stops reading again after
      // its few re-reads: every read asks the network about every account.
      const stuck = { reads: 0 };
      window.agenc.marketCall = async (method) => {
        if (method !== "wallet.moneyHistory") return { ok: true, result: null };
        stuck.reads++;
        return { ok: true, result: { query: {}, next: null, rows: [row("s1", "deposit", "5000000000")], gaps: [], catchingUp: true } };
      };
      const root2 = createRoot(document.getElementById("root"));
      flushSync(() => root2.render(<AccountHistory rate={100} network="sandbox" refresh={() => {}} seen="home-1" behindEveryMs={40} behindReads={3} />));
      [...document.querySelectorAll("button")].find(b => b.textContent === "Read money history").click();
      await wait(() => shown().includes("catching up"));
      await new Promise(r => setTimeout(r, 800));
      const stuckReads = stuck.reads;
      const stillSays = shown().includes("Still catching up.");
      root2.unmount();
      return { opened, afterPoll, afterHome, reads: state.reads, idleReads, stuckReads, stillSays };
    };
  `, { light: "platform-mac" });
  live = light!;
}, 120_000);

describe("an open history follows Home (w13 1)", () => {
  it("says it is catching up, then reads again by itself until it has", () => {
    expect(live.opened).toContain("Still catching up.");
    expect(live.afterPoll).toContain("Job funded · Money out $5.78");
    expect(live.afterPoll).not.toContain("catching up");
  });
  it("stops reading again after a few tries when the wallet never catches up, and keeps saying so", () => {
    // One read to open, then three re-reads, then none: 800 ms is room for twenty.
    expect(live.stuckReads).toBe(4);
    expect(live.stillSays).toBe(true);
  });
  it("reads again when Home changes, and not while Home is still", () => {
    expect(live.idleReads).toBe(0);
    expect(live.afterHome).toContain("Deposits collected · Money in $1.24");
  });
});
