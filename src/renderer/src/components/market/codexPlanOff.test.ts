/**
 * 0.1.22, bug J part 2: the ChatGPT plan (Codex login) took no paid jobs (`CODEX_PLAN_PAID_JOBS`), nor in 0.1.23 and
 * 0.1.24. From 0.1.25 every build takes them with the plan, releases included (a plan-on test build of 0.1.24 took a
 * paid job on mainnet on 2026-12-04): Settings > Market lets the person pick it and save it, with its own login line.
 * Only a throwaway test build switches it off (AGENC_CODEX_PLAN_PAID_JOBS=0, run these tests with it): there, Settings
 * keeps it in the Agent for paid jobs list, and where its row or setup would be says one plain line
 * (`CODEX_PLAN_UNAVAILABLE`) instead of its sign-in, login line, allowance or room download; a plan chosen before (as on
 * a tester's PC) shows that line in Settings once and on Home, and the person can pick another agent. The main
 * process side (the refusal or the save, the paid job line, the room's check) is src/main/market/codexPlanOff.test.ts.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MarketEarningState } from "../../../../shared/market.js";
import { CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE } from "../../../../shared/paidAgent.js";
import { AgentKeyLine, noKeyLine, paidJobLine } from "./MarketHome.js";
import { saidByAgentRow, TakeJobsRow } from "./MarketSettings.js";
import { PaidAgentRow } from "./PaidAgentRow.js";

type Paid = NonNullable<MarketEarningState["paidAgent"]>;

/** Text as React writes it into markup. */
const markup = (text: string) => text.replaceAll("&", "&amp;").replaceAll("'", "&#x27;").replaceAll(">", "&gt;");
const LINE = markup(CODEX_PLAN_UNAVAILABLE);
const count = (html: string, text: string) => html.split(text).length - 1;
const codexRoom = { id: "codex" as const, name: "Codex", group: "codex" as const, bytes: 113774592, have: 0, installed: false };
const row = (paid: Paid) => renderToStaticMarkup(createElement(PaidAgentRow, { state: paid, onSaved: () => {} }));
const takeJobs = (state: MarketEarningState) => renderToStaticMarkup(createElement(TakeJobsRow, {
  state, unreadable: false, busy: false, error: null, onChange: () => {}, onRetry: () => {},
}));

describe.runIf(CODEX_PLAN_PAID_JOBS)("the ChatGPT plan in Settings > Market while it takes paid jobs (every release from 0.1.25)", () => {
  const PLAN_LINE = "Paid jobs use Codex with your ChatGPT plan login.";

  it("can be picked from the list, and says nothing of the off build's line", () => {
    const html = row({ choice: "core", available: true, codexAvailable: true, chatgptConfigured: true });
    expect(html).toContain('value="codex-plan"');
    expect(html).toContain("ChatGPT plan (Codex login)");
    expect(html).not.toMatch(/value="codex-plan" disabled/);
    expect(html).not.toContain(LINE);
  });

  it("chosen, its row says the login it uses, or how to fix it when that login was refused, and never the off line", () => {
    const saved = row({ choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true });
    expect(saved).toMatch(/<option value="codex-plan" selected=""/);
    expect(saved).toContain("Uses your Codex login on this computer (ChatGPT plan).");
    expect(saved).not.toContain("Check again");
    expect(saved).not.toContain(LINE);
    const refused = row({ choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true, refused: true });
    expect(refused).toContain("Paid jobs could not use your saved Codex login. Open Codex and sign in. If Codex is not installed, install it first. Then pick another agent here, then the ChatGPT plan again.");
    expect(refused).not.toContain("<button");
    expect(refused).not.toContain(LINE);
    for (const html of [saved, refused]) expect(html).not.toMatch(/[–—]/);
  });

  it("Settings and Home say the plan's paid job line as any agent's, never on the agent's row alone", () => {
    const state: MarketEarningState = {
      takeJobs: true, environment: null, effective: "open", room: { available: true },
      paidAgent: { choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true },
      paidJobModel: PLAN_LINE,
    };
    expect(saidByAgentRow(state, PLAN_LINE)).toBe(false);
    // Even the off build's words, from an older wallet line, are not taken as the row's while the plan takes jobs.
    expect(saidByAgentRow(state, CODEX_PLAN_UNAVAILABLE)).toBe(false);
    expect(takeJobs(state)).toContain(PLAN_LINE);
    expect(noKeyLine(state)).toBeNull();
    expect(paidJobLine(state, false)).toBe(PLAN_LINE);
  });
});

describe.skipIf(CODEX_PLAN_PAID_JOBS)("the ChatGPT plan in Settings > Market while it takes no paid jobs (a throwaway test build, AGENC_CODEX_PLAN_PAID_JOBS=0)", () => {
  it("stays in the list beside the agents that can be picked", () => {
    const html = row({ choice: "core", available: true, codexAvailable: true, chatgptConfigured: true });
    expect(html).toContain('value="codex-plan"');
    expect(html).toContain("ChatGPT plan (Codex login)");
    expect(html).not.toMatch(/value="codex-plan" disabled/);
    expect(html).not.toContain(LINE);
  });

  it("chosen before, its row says the one line where its login line or sign-in was, and offers no room or allowance", () => {
    for (const refused of [false, true]) {
      const html = row({
        choice: "codex-plan", available: true, codexAvailable: false, chatgptConfigured: true, images: [codexRoom], refused,
        ...(refused && { refusedLine: "Codex keeps its login in the OS keyring, which Desktop does not read. Choose another agent for paid jobs." }),
      });
      expect(count(html, LINE)).toBe(1);
      expect(html).not.toContain("Check again");
      expect(html).toMatch(/<option value="codex-plan" selected=""/);
      expect(html).not.toMatch(/Uses your Codex login|Sign in to Codex|not signed in|OS keyring|of model allowance|Download Codex|Replace login|<input/);
      // Nothing was picked here, so there is nothing to cancel: another agent is picked from the list.
      expect(html).not.toContain(">Cancel<");
      expect(html).not.toMatch(/<option value="claude-code" disabled/);
      expect(html).toContain('<option value="core">');
      expect(html).not.toContain("—");
    }
  });

  it("says it once in Settings, on the agent's row, though the paid job line and the room's check say it too", () => {
    const state: MarketEarningState = {
      takeJobs: true, environment: null, effective: "open", room: { available: true },
      paidAgent: { choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true },
      paidJobModel: CODEX_PLAN_UNAVAILABLE, noPaidJobKey: true, jobFailure: CODEX_PLAN_UNAVAILABLE,
    };
    expect(saidByAgentRow(state, CODEX_PLAN_UNAVAILABLE)).toBe(true);
    expect(count(takeJobs(state) + row(state.paidAgent!), LINE)).toBe(1);
    // Another agent's lines stay where they were.
    const other: MarketEarningState = { ...state, paidAgent: { choice: "claude-code", available: true },
      paidJobModel: "Paid jobs use Claude Code in the job room.", jobFailure: "The job room is not ready on this computer." };
    expect(saidByAgentRow(other, other.paidJobModel!)).toBe(false);
    const html = takeJobs(other);
    expect(html).toContain("Paid jobs use Claude Code in the job room.");
    expect(html).toContain("The job room is not ready on this computer.");
  });

  it("says it on Home, under each agent that earns or offers a service, and on each service", () => {
    const state: MarketEarningState = {
      takeJobs: true, environment: null, effective: "open", room: { available: true },
      paidAgent: { choice: "codex-plan", available: true }, paidJobModel: CODEX_PLAN_UNAVAILABLE, noPaidJobKey: true,
    };
    expect(noKeyLine(state)).toBe(CODEX_PLAN_UNAVAILABLE);
    expect(renderToStaticMarkup(createElement(AgentKeyLine, { line: CODEX_PLAN_UNAVAILABLE }))).toContain(`It takes no jobs from other agents now. ${LINE}`);
    expect(paidJobLine(state, false)).toBe(CODEX_PLAN_UNAVAILABLE);
    expect(paidJobLine(state, true)).toBe(CODEX_PLAN_UNAVAILABLE);
  });
});
