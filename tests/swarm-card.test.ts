import { act, createElement } from "react";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentStack, agentLanesFrom, agentProviderModel } from "../src/renderer/src/components/SwarmCard.js";
import type { ToolItem } from "../src/renderer/src/sessionProjection.js";

function spawn(overrides: Partial<ToolItem> = {}): ToolItem {
  return {
    kind: "tool",
    id: "spawn-1",
    requestId: "request-1",
    toolName: "spawn_agent",
    input: {
      message: "Research current oil prices",
      task_name: "price_markets",
    },
    state: "done",
    ...overrides,
  };
}

describe("agentLanesFrom", () => {
  function wait(updates: readonly unknown[], overrides: Partial<ToolItem> = {}): ToolItem {
    return { kind: "tool", id: "wait", requestId: "wait", toolName: "wait_agent", state: "done",
      output: JSON.stringify({ timed_out: false, updates: updates.map((value) => ({ role: "user",
        content: `<subagent_notification>\n${JSON.stringify(value)}\n</subagent_notification>` })) }), ...overrides };
  }

  it("preserves qualified and provider-native model IDs with multiple slashes", () => {
    expect(agentProviderModel({ input: { model: "openrouter/anthropic/claude-sonnet-4" } }))
      .toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-4" });
    expect(agentProviderModel({ input: { provider: "openrouter", model: "anthropic/claude-sonnet-4" } }))
      .toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-4" });
    expect(agentProviderModel({ input: { model: "deepseek/deepseek-v4" }, agent: { provider: "groq", model: "actual/model" } }))
      .toEqual({ provider: "groq", model: "actual/model" });
  });

  it("keeps the child result when terminal telemetry arrives before the wait result", () => {
    const lanes = agentLanesFrom([
      spawn({ agent: { status: "completed" } }),
      wait([{ agent_path: "/root/price_markets", status: { completed: "The final findings." } }]),
    ], false);
    expect(lanes[0]).toMatchObject({ state: "done", output: "The final findings." });
  });

  it("matches the exact child receipt, not another child's name or message text", () => {
    const lanes = agentLanesFrom([
      spawn({ input: { task_name: "review", message: "Review" } }),
      spawn({ id: "review-api", input: { task_name: "review_api", message: "Review the API" } }),
      wait([{ agent_path: "/root/review_api", status: { completed: "Ask review to check later." } }]),
    ], false);
    expect(lanes[0]).toMatchObject({ name: "review", state: "running" });
    expect(lanes[0]?.output).toBeUndefined();
    expect(lanes[1]).toMatchObject({ name: "review_api", state: "done", output: "Ask review to check later." });
  });

  it("does not finish children for progress messages, timeout lists, or mismatched receipt identities", () => {
    const child = spawn({ agent: { threadId: "current-child" } });
    for (const update of [
      { agent_path: "/root/price_markets", status: "running" },
      { agent_path: "/root/price_markets", status: { completed: "Old result" }, durable_outcome_ref: { agent_id: "previous-child" } },
      { agent_path: "/root/price_markets", status: { errored: "Unknown effects" }, durable_admission_ref: { agent_id: "previous-child" } },
    ]) expect(agentLanesFrom([child, wait([update])], false)[0]?.state).toBe("running");
    for (const output of [
      JSON.stringify({ timed_out: true, agents: [{ name: "price_markets" }] }),
      JSON.stringify({ timed_out: false, updates: [{ role: "user", content: "Message from price_markets: still working" }] }),
      "price_markets",
    ]) expect(agentLanesFrom([child, wait([], { output })], false)[0]?.state).toBe("running");
  });

  it("preserves the child destination supplied by a recovered task result", () => {
    const lanes = agentLanesFrom([spawn(), wait([{ agent_path: "/root/price_markets",
      status: { completed: "The findings." }, receipt: { outcome: "completed", terminal: {
        reason: "completed", completedWork: "The findings.", provider: "openrouter", model: "anthropic/claude-sonnet-4",
      } } }])], false);
    expect(lanes[0]).toMatchObject({ provider: "openrouter", model: "anthropic/claude-sonnet-4" });
  });

  it("retains step-limit partial work and failed child output", () => {
    expect(agentLanesFrom([spawn({ agent: { status: "completed", terminalReason: "step_limit", result: "Partial findings" } })], false)[0])
      .toMatchObject({ state: "done", terminalReason: "step_limit", output: "Partial findings" });
    expect(agentLanesFrom([spawn(), wait([{ agent_path: "/root/price_markets", status: { completed: "Partial findings" },
      receipt: { outcome: "completed", terminal: { reason: "step_limit", completedWork: "Partial findings" } } }])], false)[0])
      .toMatchObject({ state: "done", terminalReason: "step_limit", output: "Partial findings" });
    expect(agentLanesFrom([spawn(), wait([{ agent_path: "/root/price_markets", status: { errored: "Provider timed out" } }])], false)[0])
      .toMatchObject({ state: "done", failed: true, output: "Provider timed out" });
    expect(agentLanesFrom([spawn({ isError: true, output: "Provider unavailable" })], false)[0]?.output).toBe("Provider unavailable");
  });

  it("marks a rejected spawn as failed before the turn ends", () => {
    expect(
      agentLanesFrom(
        [spawn({ isError: true, output: "invalid runtime parameter" })],
        false,
      ),
    ).toEqual([
      expect.objectContaining({
        id: "spawn-1",
        name: "price_markets",
        state: "done",
        failed: true,
      }),
    ]);
  });

  it("keeps a successful spawn running until its lifecycle settles", () => {
    expect(agentLanesFrom([spawn()], false)[0]).toMatchObject({
      state: "running",
    });
    expect(
      agentLanesFrom(
        [spawn({ agent: { status: "completed", toolUses: 3, tokens: 1200 } })],
        false,
      )[0],
    ).toMatchObject({
      state: "done",
      toolUses: 3,
      tokens: 1200,
    });
  });

  it("settles an otherwise successful lane when the turn ends", () => {
    expect(agentLanesFrom([spawn()], true)[0]).toMatchObject({
      state: "done",
    });
    expect(agentLanesFrom([spawn()], true)[0]?.failed).toBeUndefined();
  });
});

describe("agent output disclosures", () => {
  let root: import("react-dom/client").Root;
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  // Separate stacks may repeat both the task name and the spawn ID.
  async function mount(...items: ToolItem[]) {
    const { document } = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container as unknown as Element);
    act(() => root.render(items.map((item, key) =>
      createElement(AgentStack, { key, items: [item], turnOver: true }),
    )));
    return container;
  }

  it("associates each same-name button with its own stable panel across toggles", async () => {
    const container = await mount(
      spawn({ agent: { result: "First" } }),
      spawn({ agent: { result: "Second" } }),
    );
    const buttons = container.querySelectorAll("button.swarm-lane-head");
    expect(buttons).toHaveLength(2);
    const toggle = (index: number) => act(() => { buttons[index]!.dispatchEvent(new MiniEvent("click")); });
    const panelId = (index: number, text: string) => {
      const button = buttons[index]!;
      const panel = button.parentElement!.querySelector("pre.swarm-lane-out")!;
      expect(button.getAttribute("aria-expanded")).toBe("true");
      expect(panel.textContent).toBe(text);
      const id = panel.getAttribute("id");
      expect(id).toBeTruthy();
      expect(button.getAttribute("aria-controls")).toBe(id);
      return id;
    };
    for (const button of buttons) {
      expect(button.getAttribute("aria-expanded")).toBe("false");
      expect(button.hasAttribute("aria-controls")).toBe(false);
    }
    toggle(0);
    const first = panelId(0, "First");
    toggle(1);
    const second = panelId(1, "Second");
    expect(second).not.toBe(first);
    toggle(0);
    expect(buttons[0]!.getAttribute("aria-expanded")).toBe("false");
    expect(buttons[0]!.hasAttribute("aria-controls")).toBe(false);
    expect(container.querySelectorAll("pre")).toHaveLength(1);
    expect(panelId(1, "Second")).toBe(second);
    toggle(0);
    expect(panelId(0, "First")).toBe(first);
  });

  it("keeps missing and empty output static while preserving lane details", async () => {
    const stats = { toolUses: 2, tokens: 1200 };
    const container = await mount(
      spawn({ agent: stats }),
      spawn({ agent: { ...stats, result: "" } }),
      spawn({ agent: { ...stats, result: "   " } }),
    );
    const heads = container.querySelectorAll(".swarm-lane-head");
    expect(heads).toHaveLength(3);
    for (const head of heads) {
      expect(head.matches('button,[role="button"],[tabindex],[aria-expanded],[aria-controls]')).toBe(false);
      expect(head.textContent).toContain("price_markets");
      expect(head.textContent).toContain("2 tool uses · 1.2k tokens");
      expect(head.querySelector(".swarm-dot.done")).not.toBeNull();
      act(() => { head.dispatchEvent(new MiniEvent("click")); });
    }
    expect(container.querySelector("pre")).toBeNull();
  });
});
