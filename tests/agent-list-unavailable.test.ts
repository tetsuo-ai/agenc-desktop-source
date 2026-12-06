/**
 * An agent that cannot start a chat here (Hermes Agent without a key for its provider): the Agent list shows its row,
 * which cannot be picked and says why in the row and on hover (its title), instead of offering it and refusing at start. No sentence
 * is printed under the list (product decision, 2026-11-22: "remove the deepseek line from hermes").
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import * as AgentPicker from "../src/renderer/src/components/AgentPicker.js";
import { agentRow } from "../src/renderer/src/components/AgentPicker.js";
import type { OutsideAgentView } from "../src/shared/outsideAgents.js";

const reason = "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers.";
const hermes: OutsideAgentView = { id: "hermes", label: "Hermes Agent", installed: true, version: "0.23.2", unavailable: reason };
const grok: OutsideAgentView = { id: "grok", label: "Grok Build", installed: true, version: "1.0.89" };

describe("an agent that cannot start here", () => {
  it("cannot be picked, and says why on hover", () => {
    expect(agentRow(hermes, "agenc", {})).toEqual({ blocked: true, title: reason, unavailable: reason });
    expect(agentRow(grok, "agenc", {})).toEqual({ blocked: false });
    // A chat that already uses it keeps its row as the current one, still marked.
    expect(agentRow(hermes, "hermes", {})).toEqual({ blocked: false, title: reason, unavailable: reason });
    // A missing one only says that it is missing.
    expect(agentRow({ ...hermes, installed: false, version: null }, "agenc", {})).toEqual({ blocked: true, title: "Not installed on this computer" });
  });

  it("prints no reason under the list: the row's hover says it", () => {
    expect("AgentUnavailableNotes" in AgentPicker).toBe(false);
    expect(reason).not.toMatch(/[\u2014\u2013]/);
  });
});

describe("Hermes Agent's own screen", () => {
  it("is not offered: a chat's Hermes home and gateway are Desktop's, and its screen would run in the person's own", async () => {
    const { OpenInCliButton } = await import("../src/renderer/src/components/OutsideChatControls.js");
    const state = { hasConversation: true } as unknown as import("../src/shared/outsideAgents.js").OutsideChatState;
    const button = (harness: import("../src/shared/outsideAgents.js").OutsideAgentId) =>
      renderToStaticMarkup(createElement(OpenInCliButton, { sessionId: "oa-1", harness, state, running: false }));
    expect(button("hermes")).toBe("");
    expect(button("grok")).toContain("Open in Grok Build");
  });
});

describe("the reason in the Agent list's row (rt17-a bug 6)", () => {
  it("shows under the agent's name, not only on hover", () => {
    const antigravity = "Antigravity needs a Gemini API key in Settings > Providers.";
    const { AgentItemName } = AgentPicker as unknown as { AgentItemName?: (props: { name: string; unavailable?: string }) => unknown };
    expect(typeof AgentItemName).toBe("function");
    const row = renderToStaticMarkup(createElement(AgentItemName as never, { name: "Antigravity CLI", unavailable: antigravity }));
    // One short line shows, the whole reason is its title and is read out in full.
    expect(row).toContain(`<span class="mep-sub-note agent-unavailable-reason" title="Antigravity needs a Gemini API key in Settings &gt; Providers."><span aria-hidden="true">Needs a Gemini API key.</span><span class="visually-hidden">Antigravity needs a Gemini API key in Settings &gt; Providers.</span></span>`);
    expect(row).toContain(">unavailable</span>");
    const plain = renderToStaticMarkup(createElement(AgentItemName as never, { name: "Grok Build" }));
    expect(plain).toBe('<span class="mep-sub-title">Grok Build</span>');
  });
});

describe("Hermes's reason fits on one line", () => {
  it("shows a short line in the row and the whole reason on hover, with no em dash", () => {
    const full = "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers.";
    const html = renderToStaticMarkup(createElement(AgentPicker.AgentItemName, { name: "Hermes Agent", unavailable: full }));
    expect(html).toContain('<span aria-hidden="true">No DeepSeek key to use.</span>');
    expect(html).toContain(`title="${full.replace(">", "&gt;")}"`);
    expect(full).not.toMatch(/[—–]/);
  });
});
