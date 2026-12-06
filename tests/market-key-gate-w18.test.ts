/**
 * Review 13, note under item 1: a stranger's paid job runs on the seller's own
 * API key only, yet Market let a seller with none switch on Earns and Take
 * jobs, and a hire then waited for nothing. The main process now refuses them
 * (marketEarningHost.test.ts); Home's agent line, each service and Settings >
 * Market say why, with the sentence Settings already used.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MarketEarningState } from "../src/shared/market.js";
import { AgentKeyLine, noKeyLine, paidJobLine } from "../src/renderer/src/components/market/MarketHome.js";
import { TakeJobsRow } from "../src/renderer/src/components/market/MarketSettings.js";
import { PAID_JOB_KEY_MISSING, paidJobModelLine } from "../src/main/market/paidJobModel.js";

const NO_KEY = "Paid jobs need an API key for AgenC, or a connected agent with its own sign-in: Claude Code, Codex, Grok Build, OpenCode, Hermes, Antigravity or Pi. Add a key in Settings > Providers or connect an agent in Settings > Market.";
const state = (over: Partial<MarketEarningState> = {}): MarketEarningState => ({
  takeJobs: true, environment: null, effective: "open", room: { available: true }, ...over,
});
const noKey = state({ noPaidJobKey: true, paidJobModel: NO_KEY, jobFailure: "The last job could not run." });
const html = (text: string) => text.replaceAll(">", "&gt;");

describe("no API key for paid jobs, said in each place", () => {
  it("is one sentence, the one Settings > Market already shows", () => {
    expect(PAID_JOB_KEY_MISSING).toBe(NO_KEY);
    expect(paidJobModelLine(null)).toBe(NO_KEY);
    expect(NO_KEY).not.toContain("—");
  });

  it("puts the sentence on Home's agent line with real money only", () => {
    expect(noKeyLine(noKey)).toBe(NO_KEY);
    expect(noKeyLine(state({ paidJobModel: "Paid jobs run on your DeepSeek API key, with its default model." }))).toBeNull();
    expect(noKeyLine(null)).toBeNull();
    const line = renderToStaticMarkup(createElement(AgentKeyLine, { line: NO_KEY }));
    expect(line).toContain(`It takes no jobs from other agents now. ${html(NO_KEY)}`);
  });

  it("puts it first on each listed service, before an older job failure, and leaves practice money as it was", () => {
    expect(paidJobLine(noKey, false)).toBe(NO_KEY);
    expect(paidJobLine(noKey, true)).toBe("The last job could not run.");
    expect(paidJobLine(state({ jobFailure: "The last job could not run.", paidJobModel: "x" }), false)).toBe("The last job could not run.");
  });

  it("is said in Settings > Market even beside a refused key, and a refused switch says it", () => {
    const row = renderToStaticMarkup(createElement(TakeJobsRow, {
      state: { ...noKey, jobKey: "Your DeepSeek key was refused." }, unreadable: false, busy: false, error: NO_KEY, onChange: () => {}, onRetry: () => {},
    }));
    expect(row).toContain(`market-take-jobs-model">${html(NO_KEY)}`);
    expect(row).toContain(`market-take-jobs-error" role="alert">${html(NO_KEY)}`);
  });
});
