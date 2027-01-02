import { afterEach, expect, it, vi } from "vitest";

import type { ToolItem } from "../src/renderer/src/sessionProjection.js";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => vi.unstubAllGlobals());

function itemsFor(result: string): ToolItem[] {
  const notification = { agent_path: "/root/review", status: { completed: result } };
  const content = `<subagent_notification>${JSON.stringify(notification)}</subagent_notification>`;
  return [
    { kind: "tool", id: "spawn", requestId: "spawn", toolName: "spawn_agent", state: "done",
      input: { task_name: "review", message: "Review the draft" } },
    { kind: "tool", id: "wait", requestId: "wait", toolName: "wait_agent", state: "done",
      output: JSON.stringify({ updates: [{ content }] }) },
  ];
}

const prefix = "a".repeat(3999);
const exact = "a".repeat(3998) + "😀";

it.each([
  ["backs up when an emoji crosses the cut", prefix + "😀", prefix + "…"],
  ["keeps an emoji ending at exactly 4000 UTF-16 units", exact, exact],
  ["leaves a short result alone", "Done 😀", "Done 😀"],
  ["keeps 4000 units before the ellipsis at a plain cut", prefix + "bc", prefix + "b…"],
])("subagent notification: %s", async (_, result, expected) => {
  const dom = installMiniDom();
  const sideEffect = vi.fn();
  vi.stubGlobal("fetch", sideEffect);
  dom.window.agenc = { prompt: sideEffect, savePastedText: sideEffect };
  dom.document.addEventListener("submit", sideEffect);
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AgentStack } = await import("../src/renderer/src/components/SwarmCard.js");
  const container = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => root.render(createElement(AgentStack, { items: itemsFor(result), turnOver: false })));
    const button = container.querySelector("button.swarm-lane-head")!;
    expect(button.textContent).toContain("review");
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    const output = container.querySelector(".swarm-lane-out")?.textContent;
    expect(output).toHaveLength(expected.length);
    expect(output).toBe(expected);
    expect(sideEffect).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});
