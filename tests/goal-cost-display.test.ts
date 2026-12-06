import { readFileSync } from "node:fs";
import { createElement, type ComponentProps, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Render the production sheet in place; these checks do not need a compositor.
vi.mock("react-dom", async original => ({
  ...await original<typeof import("react-dom")>(),
  createPortal: (node: ReactNode) => node,
}));

import { loadSettings, saveSettings } from "../src/renderer/src/settings.js";
import { GoalStageLine } from "../src/renderer/src/components/GoalStageLine.js";
import { TokenCorePanel } from "../src/renderer/src/components/SessionContextPanel.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { goalClosingMessage, goalNarrationDisplayText } from "../src/renderer/src/goalNarration.js";
import { missingGoalItems, rememberedGoalItems, rememberGoalItems } from "../src/renderer/src/goalNarrationStore.js";
import { loadSessionMeta, sessionLastInteractionIsGoal, updateSessionMeta } from "../src/renderer/src/sessionMeta.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";

const entries = new Map<string, string>();
const storage = {
  getItem: (key: string) => entries.get(key) ?? null,
  setItem: (key: string, value: string) => { entries.set(key, value); },
};
beforeEach(() => {
  entries.clear();
  vi.stubGlobal("window", { localStorage: storage, agenc: { platform: "linux" } });
  vi.stubGlobal("document", { body: {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("Show cost in Goals preference", () => {
  it("defaults off on a fresh install", () => {
    expect(loadSettings().showCostInGoals).toBe(false);
  });

  it("migrates an existing profile to off without changing its budget caps", () => {
    storage.setItem("agenc-desktop:goal-max-cost-usd", "5");
    storage.setItem("agenc-desktop:goal-max-hours", "1.5");
    storage.setItem("agenc-desktop:link-previews-on", "0");
    const settings = loadSettings();
    expect(settings.showCostInGoals).toBe(false);
    expect(settings.goalMaxCostUsd).toBe(5);
    expect(settings.goalMaxHours).toBe(1.5);
    expect(settings.linkPreviews).toBe(false);
  });

  it("persists both an explicit opt-in and a later opt-out across reloads", () => {
    for (const showCostInGoals of [true, false]) {
      const current = loadSettings();
      expect(saveSettings({ ...current, showCostInGoals })).toBe(true);
      expect(loadSettings().showCostInGoals).toBe(showCostInGoals);
      expect(loadSettings().goalMaxCostUsd).toBe(current.goalMaxCostUsd);
      expect(loadSettings().goalMaxHours).toBe(current.goalMaxHours);
    }
  });

  it("requires an explicit valid opt-in when storage is malformed or unavailable", () => {
    storage.setItem("agenc-desktop:show-cost-in-goals", "true");
    expect(loadSettings().showCostInGoals).toBe(false);
    vi.stubGlobal("window", { localStorage: { getItem: () => { throw Error("blocked"); } } });
    expect(loadSettings().showCostInGoals).toBe(false);
  });
});

describe("Goal stage cost rendering", () => {
  it.each([undefined, false, true])("renders the screenshot's stage with setting %s", showCostInGoals => {
    const markup = renderToStaticMarkup(createElement(GoalStageLine, {
      stage: "workflow.plan", costUsd: 0.01, costEstimated: true, showCostInGoals,
    }));
    expect(markup).toContain("planning the change");
    expect(markup).toContain("a fresh agent reads the repo and writes the plan");
    if (showCostInGoals) expect(markup).toContain("Estimated cost: $0.01.");
    else {
      expect(markup).not.toContain("$");
      expect(markup).not.toContain("estimated");
    }
  });

  it("keeps reported, zero and unavailable costs as before when enabled", () => {
    const render = (costUsd?: number) => renderToStaticMarkup(createElement(GoalStageLine, {
      stage: "workflow.plan", showCostInGoals: true, costUsd,
    }));
    expect(render(0.01)).toContain("$0.01");
    expect(render(0.01)).not.toContain("estimated");
    expect(render(0)).toContain("$0.00");
    expect(render()).not.toContain("$");
  });
});

describe("Goal narration and saved run summaries", () => {
  it.each(["completed", "failed", "cancelled"])("hides and restores a saved %s run's cost", status => {
    const text = goalClosingMessage({ runId: "run", status, costUsd: 2.5, costEstimated: true });
    // The same storage format is used by existing installations.
    rememberGoalItems("chat", [{ kind: "assistant", id: "goal-result:run", text }], storage);
    const items = rememberedGoalItems("chat", storage);
    const render = (showCostInGoals?: boolean) => renderToStaticMarkup(createElement(Transcript, {
      items, streaming: false, showCostInGoals,
    }));
    for (const setting of [undefined, false, true, false]) {
      const markup = render(setting);
      if (setting) expect(markup).toContain("Estimated cost: $2.50.");
      else {
        expect(markup).not.toContain("$");
        expect(markup).not.toContain("Estimated cost");
      }
      expect(markup).toContain(status === "completed" ? "Done." : "Your files are unchanged.");
    }
    expect(rememberedGoalItems("chat", storage)[0]?.text).toBe(text);
    expect(goalNarrationDisplayText(text, true)).toBe(text);
  });

  it("preserves ordinary chat text and task content that mentions money", () => {
    const markup = renderToStaticMarkup(createElement(Transcript, {
      streaming: false, showCostInGoals: false,
      items: [
        { kind: "assistant", id: "chat-message", text: "Estimated cost: $3.00." },
        { kind: "assistant", id: "goal-stage:run:plan#1", text: "The product price is $10.00." },
      ],
    }));
    expect(markup).toContain("Estimated cost: $3.00.");
    expect(markup).toContain("The product price is $10.00.");
  });
});

const usage = { inputTokens: 120, outputTokens: 30, totalTokens: 150, costUsd: 0.0123, costKnown: true, costEstimated: true };
const panelProps: ComponentProps<typeof TokenCorePanel> = {
  sessionId: "goal-session", connectionGeneration: 1,
  model: null, provider: null, modelLabel: "Unknown model", providerLabel: "Unknown provider",
  reportedContextTokens: null, lastUsage: usage, lastTurnModels: [],
  spend: { ...usage, turns: 2, turnsKnown: true, totalsKnown: true, modelUsage: [], unattributedTokens: 0 },
  running: false, liveOutputTokens: 0, pinned: true,
  onTogglePinned: () => {}, onOpenActivity: () => {}, onClose: () => {}, onUsageSnapshot: () => {},
};
describe("Goal run usage details", () => {
  it("keeps both chat cost rows when migrating a legacy mixed history without lastInteraction", () => {
    storage.setItem("agenc-desktop:session-meta", JSON.stringify({ chat: { title: "Build it" } }));
    rememberGoalItems("chat", [
      { kind: "user", id: "goal-ask:run", text: "Build it" },
      { kind: "assistant", id: "goal-result:run", text: goalClosingMessage({ runId: "run", status: "completed" }) },
    ], storage);
    const daemonItems: readonly TranscriptItem[] = [
      { kind: "user", id: "chat-prompt", text: "Explain the change" },
      { kind: "assistant", id: "chat-answer", text: "Here is the explanation." },
    ];
    const restored = [...daemonItems, ...missingGoalItems(rememberedGoalItems("chat", storage), daemonItems)];
    const meta = loadSessionMeta().chat;
    expect(meta?.lastInteraction).toBeUndefined();
    expect(restored.filter(item => item.kind === "user").at(-1)?.id).toBe("goal-ask:run");
    const goalContext = sessionLastInteractionIsGoal(meta, restored);
    expect(goalContext).toBe(false);
    expect(loadSettings().showCostInGoals).toBe(false);
    const markup = renderToStaticMarkup(createElement(TokenCorePanel, {
      ...panelProps, showCost: loadSettings().showCostInGoals || !goalContext,
    }));
    expect(markup.match(/Estimated cost/g)).toHaveLength(2);
    expect(markup.match(/\$0\.0123 estimated/g)).toHaveLength(2);
  });

  it("keeps ordinary chat costs visible after Goal, chat, and reload", () => {
    const goalItems: readonly TranscriptItem[] = [
      { kind: "user", id: "goal-ask:run", text: "Build it" },
      { kind: "assistant", id: "goal-result:run", text: goalClosingMessage({ runId: "run", status: "completed" }) },
    ];
    rememberGoalItems("chat", goalItems, storage);
    updateSessionMeta({}, "chat", { lastInteraction: "goal" });
    expect(sessionLastInteractionIsGoal(loadSessionMeta().chat, goalItems)).toBe(true);

    // Goal mode is now off and an ordinary prompt has been submitted.
    updateSessionMeta(loadSessionMeta(), "chat", { lastInteraction: "chat" });
    const daemonItems: readonly TranscriptItem[] = [
      { kind: "user", id: "chat-prompt", text: "Explain the change" },
      { kind: "assistant", id: "chat-answer", text: "Here is the explanation." },
    ];
    // Restoration appends local Goal narration after the daemon transcript.
    const restored = [...daemonItems, ...missingGoalItems(rememberedGoalItems("chat", storage), daemonItems)];
    expect(restored.filter(item => item.kind === "user").at(-1)?.id).toBe("goal-ask:run");
    const goalContext = sessionLastInteractionIsGoal(loadSessionMeta().chat, restored);
    expect(goalContext).toBe(false);
    const markup = renderToStaticMarkup(createElement(TokenCorePanel, {
      ...panelProps, showCost: loadSettings().showCostInGoals || !goalContext,
    }));
    expect(markup).toContain("$0.0123 estimated");

    // A later Goal restores Goal-specific presentation, including after reload.
    updateSessionMeta(loadSessionMeta(), "chat", { lastInteraction: "goal" });
    expect(sessionLastInteractionIsGoal(loadSessionMeta().chat, restored)).toBe(true);
    expect(sessionLastInteractionIsGoal(undefined, goalItems)).toBe(true);
    expect(sessionLastInteractionIsGoal(undefined, daemonItems)).toBe(false);
  });

  it("records interaction type at both production submission paths", () => {
    const app = readFileSync(new URL("../src/renderer/src/App.tsx", import.meta.url), "utf8");
    const goalStart = app.slice(app.indexOf("const narrateIn ="), app.indexOf("const failed =", app.indexOf("const narrateIn =")));
    expect(goalStart).toContain('changeSessionMeta(sessionId, { lastInteraction: "goal", goalRunId: runId })');
    const chatStart = app.slice(app.indexOf("const sendPrompt ="), app.indexOf("const busyRetryDelaysMs ="));
    expect(chatStart).toMatch(/updateSessionMeta\(current, sessionId, \{\s*lastInteraction: "chat"/);
    expect(app).toContain("sessionLastInteractionIsGoal(activeSession === null ? undefined : sessionMeta[activeSession.sessionId], activeTranscript)");
  });

  it.each([false, true])("renders cost rows only when enabled (%s) and always keeps tokens", showCost => {
    const markup = renderToStaticMarkup(createElement(TokenCorePanel, { ...panelProps, showCost }));
    expect(markup).toContain("Total tokens");
    expect(markup).toContain("150");
    expect(markup).toContain("Completed turns");
    if (showCost) {
      expect(markup.match(/Estimated cost/g)).toHaveLength(2);
      expect(markup.match(/\$0\.0123 estimated/g)).toHaveLength(2);
    } else {
      expect(markup).not.toContain("Estimated cost");
      expect(markup).not.toContain("$");
    }
  });

  it("preserves cost displays for ordinary chat callers", () => {
    const markup = renderToStaticMarkup(createElement(TokenCorePanel, panelProps));
    expect(markup).toContain("$0.0123 estimated");
  });
});

it("retains a reported final cost after the active Goal stage closes", () => {
  const text = goalClosingMessage({ runId: "wf-1", status: "completed", costUsd: 0.17 });
  expect(text).toContain("Cost: $0.17.");
  expect(text).not.toContain("Estimated");
  expect(goalNarrationDisplayText(text, false)).not.toContain("Cost:");
  expect(goalNarrationDisplayText(text, true)).toBe(text);
});


it("shows a positive sub-cent charge and unknown accounting honestly in the live Goal line", () => {
  const small = renderToStaticMarkup(createElement(GoalStageLine, { stage: "workflow.plan", showCostInGoals: true, costUsd: 0.0032 }));
  expect(small).toContain("&lt;$0.01");
  expect(small).not.toContain("$0.00");
  const unknown = renderToStaticMarkup(createElement(GoalStageLine, { stage: "workflow.plan", showCostInGoals: true, costUnknown: "unpriced" }));
  expect(unknown).toContain("Cost unavailable: some usage is unpriced.");
  expect(unknown).not.toContain("$0.00");
});
