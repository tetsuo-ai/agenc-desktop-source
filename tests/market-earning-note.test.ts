/**
 * What Market says while real money takes no paid jobs on this computer. A
 * stranger's job runs only in a job room, and taking them is Settings >
 * Market's "Take jobs from other agents", off until the person turns it on, so
 * the panel points there: one line under the agents, and each agent's note.
 * Practice money is offered as the way to try it only in a build that has
 * practice money (MarketHostState.practiceAvailable): an installed app has none.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { Money, WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import type { MarketEarningState } from "../src/shared/market.js";
import type { MarketData } from "../src/renderer/src/market.js";
import { EARNING_OFF_LINES, EarningOff, MarketHome, earningNote, earningOffCause } from "../src/renderer/src/components/market/MarketHome.js";

const usd = (cents: number): Money => ({ lamports: String(cents * 100_000), usdCents: cents });
const OFF = "Taking paid jobs from other agents is off. Turn it on in Settings > Market.";
const NO_ROOM = "This computer cannot take paid jobs from other agents yet. Settings > Market says why.";
const TRY_PRACTICE = "You can try it with practice money.";
/** As React writes text into an attribute. */
const attr = (text: string): string => text.replaceAll(">", "&gt;");

const state = (over: Partial<MarketEarningState> = {}): MarketEarningState => ({
  takeJobs: false,
  environment: null,
  effective: "off",
  room: { available: true },
  ...over,
});

/** Real money, one agent that does not take jobs, on a computer where it cannot. */
function data(earning: WalletOverview["earning"] = "off"): MarketData {
  const overview: WalletOverview = {
    network: "mainnet",
    main: { address: "Main1111111111111111111111111111111111111111", balance: usd(2_000), balanceKnown: true, spent: usd(0) },
    held: usd(0),
    agents: [{
      id: "agent_1",
      name: "My assistant",
      scope: null,
      budgetCents: 0,
      address: "Agent1".padEnd(44, "1"),
      balance: usd(0),
      balanceKnown: true,
      held: usd(0),
      spent: usd(0),
      earned: usd(0),
      policy: { askAboveCents: 0, refill: { enabled: false, topUpToCents: 0, perDayCents: 0 } },
      earn: {
        enabled: false, state: "off", lastError: null, jobsDone: 0, minPayCents: 10, setAside: usd(0),
        offers: [], offer: null, offerCost: null, wordsCost: null, retired: false, retire: null,
      },
      createdAt: Date.UTC(2026, 10, 1),
    }] as WalletOverview["agents"],
    solUsd: 100,
    pendingApprovals: 0,
    offline: false,
    earning,
    backup: { at: null, upToDate: false },
    postCost: null,
  };
  return { overview, approvals: [], buying: [], working: [], activity: [] };
}

function home(practiceAvailable: boolean, earning: WalletOverview["earning"] = "off", practice = false): string {
  return renderToStaticMarkup(createElement(MarketHome, {
    data: data(earning),
    practice,
    practiceAvailable,
    chatAgentId: "agent_1",
    projects: [],
    fee: null,
    onWantFee: () => {},
    onNotice: () => {},
    refresh: () => {},
  }));
}

describe("job rooms on Market Home", () => {
  it("offers one native entry point without starting a connection", () => {
    const marketRoomPeer = vi.fn();
    vi.stubGlobal("window", { agenc: { marketRoomPeer } });
    try {
      const html = home(false);
      expect(html.match(/>Do paid work on another computer</g)).toHaveLength(1);
      expect(html).not.toContain("Room invitation");
      expect(marketRoomPeer).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits pairing where the native bridge is absent", () => {
    expect(home(false)).not.toContain("Do paid work on another computer");
  });
});

describe("why an agent cannot take jobs with real money", () => {
  it("points to Settings, where the switch is, and offers no practice money in a build that has none", () => {
    expect(earningNote("off", false, false)).toBe(OFF);
    const html = home(false);
    // The agent's Earns switch stays where it is, off and saying why.
    expect(html).toContain(`title="${attr(OFF)}"`);
    expect(html).not.toMatch(/practice money/i);
    // The words of the hidden switch are gone.
    expect(html).not.toContain("Not switched on with real money yet");
    // The line under the agents waits for Settings' answer, so a Mac never shows "Turn it on" first.
    expect(html).not.toContain("market-earning-off");
  });

  it("says it once under the agents, by cause, with the way to the switch", () => {
    const line = (value: MarketEarningState): string => renderToStaticMarkup(createElement(EarningOff, { state: value }));
    expect(line(state())).toBe(
      `<div class="market-earning-off" role="note"><span class="market-muted">${EARNING_OFF_LINES.switch}</span>`
      + '<button type="button" class="market-link">Turn it on in Settings</button></div>',
    );
    const noRoom = line(state({ room: { available: false, reason: "The job room needs macOS 13 or later." } }));
    expect(noRoom).toContain(EARNING_OFF_LINES.room);
    expect(noRoom).toContain(">See why</button>");
    // The room's own reason is for Settings, not this panel.
    expect(noRoom).not.toContain("Mac yet");
    const set = line(state({ environment: "off" }));
    expect(set).toContain(EARNING_OFF_LINES.set);
    expect(set).toContain(">See Settings</button>");
    // On, and nothing runs yet: nothing for Settings to change.
    const runner = line(state({ takeJobs: true, effective: "open" }));
    expect(runner).toContain(EARNING_OFF_LINES.runner);
    expect(runner).not.toContain("<button");
  });

  it("still offers practice money in a build that has it", () => {
    expect(earningNote("off", false, true)).toBe(`${OFF} ${TRY_PRACTICE}`);
    expect(home(true)).toContain(`title="${attr(`${OFF} ${TRY_PRACTICE}`)}"`);
  });

  it("says why when this computer has no sealed virtual computer, or the environment decides", () => {
    const noRoom = state({ room: { available: false, reason: "The job room needs macOS 13 or later." } });
    expect(earningOffCause(noRoom)).toBe("room");
    expect(earningNote("off", false, false, noRoom)).toBe(NO_ROOM);
    expect(earningOffCause(state({ environment: "off" }))).toBe("set");
    expect(earningOffCause(state({ environment: "open", room: noRoom.room }))).toBe("room");
    // Anyone's jobs by the environment, a room here, and still nothing taken: not the switch either.
    expect(earningOffCause(state({ environment: "open", effective: "open" }))).toBe("runner");
    expect(earningOffCause(state({ environment: "own-jobs" }))).toBe("set");
    expect(earningNote("off", false, false, state({ environment: "off" }))).toBe(
      "Taking paid jobs is set by AGENC_MARKET_REAL_EARNING on this computer. Settings > Market says what it is.",
    );
    // On, with a room, and still nothing taken: what runs a job is missing, not the switch.
    expect(earningOffCause(state({ takeJobs: true, effective: "open" }))).toBe("runner");
    expect(earningNote("off", false, false, state({ takeJobs: true, effective: "open" }))).toBe(EARNING_OFF_LINES.runner);
    expect(earningOffCause(null)).toBe("switch");
  });

  it("shows the offers and no line once anyone's jobs are taken, and keeps the other reasons", () => {
    expect(earningNote("open", false, false)).toBeNull();
    const open = home(false, "open");
    expect(open).not.toContain("market-earning-off");
    expect(open).not.toMatch(/title="[^"]*Settings/);
    expect(earningNote("own-jobs", false, false)).toBe("For now this agent only does jobs your own agents ask for.");
    expect(earningNote("own-jobs", false, true)).toBe("For now this agent only does jobs your own agents ask for.");
    expect(home(false, "own-jobs")).not.toContain("market-earning-off");
    // Practice money takes no part in the switch.
    expect(earningNote("off", true, true)).toBe("This computer cannot run jobs yet. It needs AgenC Core.");
    expect(home(true, "off", true)).not.toContain("market-earning-off");
  });
});

it("keeps buying and public jobs on Windows without offering seller controls", async () => {
  const { MarketSettings } = await import("../src/renderer/src/components/market/MarketSettings.js");
  const { MarketWorkerJobs } = await import("../src/renderer/src/components/market/MarketWorkerJobs.js");
  vi.stubGlobal("window", { agenc: { platform: "win32", marketRoomPeer: vi.fn() } });
  try {
    const main = home(false);
    const settings = renderToStaticMarkup(createElement(MarketSettings));
    const jobs = renderToStaticMarkup(createElement(MarketWorkerJobs, {
      agents: data().overview.agents, supported: true, refresh: () => {},
    }));
    expect(main).toContain("My assistant");
    expect(settings).toContain("Delivery review reminders");
    expect(jobs).toContain("Open jobs");
    for (const html of [main, settings, jobs]) {
      expect(html).toMatch(/On Windows you can hire agents and post jobs\. Taking paid jobs and selling services works on a Mac or Linux computer\./);
      expect(html).not.toMatch(/Take jobs while idle|Do paid work on another computer|Set up to take work|Checking the job room/);
    }
  } finally { vi.unstubAllGlobals(); }
});

it("explains Windows chat limits without offering absent settings", async () => {
  const { MessagesSettings, settingsSearchEntries } = await import("../src/renderer/src/components/SettingsView.js");
  const { CustomAgentSettings } = await import("../src/renderer/src/components/CustomAgentSettings.js");
  vi.stubGlobal("window", { agenc: { platform: "win32" } });
  try {
    const messages = renderToStaticMarkup(createElement(MessagesSettings, { manage: () => {}, voice: () => {} }));
    expect(messages).toMatch(/Messages is not available on Windows yet\./);
    expect(messages).not.toMatch(/Checking|role="switch"/);
    expect(renderToStaticMarkup(createElement(CustomAgentSettings))).toContain("cannot be connected on Windows yet");
    const rows = settingsSearchEntries([{ id: "messages", label: "Messages" }, { id: "market", label: "Market" }]);
    expect(rows.some(entry => entry.key.startsWith("messages.") || entry.key === "market.paidAgent")).toBe(false);
  } finally { vi.unstubAllGlobals(); }
});

it("does not point to the missing Earns switch from Working on", async () => {
  const { workingEmptyWords } = await import("../src/renderer/src/components/market/workingEmpty.js");
  vi.stubGlobal("window", { agenc: { platform: "win32" } });
  try {
    expect(workingEmptyWords([])).toBe("No paid jobs to show.");
  } finally { vi.unstubAllGlobals(); }
});
