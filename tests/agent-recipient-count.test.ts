/**
 * The Agent list's recipient count: how many agents the message goes to, out of three, and how to make room at the
 * limit. The real AgentList and useAgentRecipients in a minimal DOM:
 *
 * - one, two and three recipients show "1 of 3", "2 of 3", "3 of 3" in a live status region;
 * - at three, the hint to remove one shows, the unselected toggles are disabled, and removing a selected agent
 *   brings the count back to two and re-enables them;
 * - the ordinary picker (no recipients) draws no count and no toggles, and a blocked agent stays disabled.
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

let dom: MiniDom;
const roots: Array<{ unmount: () => void }> = [];

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
afterEach(async () => {
  const mounted = roots.splice(0);
  await act(async () => { for (const root of mounted) root.unmount(); });
  vi.unstubAllGlobals();
});

const agents = [
  { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.328" },
  { id: "codex", label: "Codex", installed: true, version: "0.169.0" },
  { id: "grok", label: "Grok Build", installed: true, version: "1.0.5" },
  { id: "antigravity", label: "Antigravity CLI", installed: false, version: null },
];

const hasClass = (el: MiniElement | null | undefined, name: string): boolean =>
  (el?.getAttribute("class") ?? "").trim().split(/\s+/).includes(name);

function itemNamed(name: string): MiniElement | undefined {
  return dom.document.querySelectorAll(".agent-sub-item").find(el => el.querySelector(".mep-sub-title")?.textContent === name);
}

async function mount(options: { withRecipients: boolean; timeline?: boolean }) {
  dom.window.agenc = {
    timeline: options.timeline ?? true,
    outsideAgents: async () => ({ enabled: true, agents }),
  };
  const { AgentList } = await import("../src/renderer/src/components/AgentPicker.js");
  const { useAgentRecipients } = await import("../src/renderer/src/useAgentRecipients.js");
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  roots.push(root);
  function Host() {
    const group = useAgentRecipients({
      primary: "agenc", draftKey: "draft-1", enabled: options.withRecipients,
      send: async () => "s", opened: () => {}, error: () => {},
    });
    return createElement(AgentList, {
      active: "agenc", onPick: async () => null, onDone: () => {},
      ...(group.recipients !== undefined ? { recipients: group.recipients } : {}),
    });
  }
  await act(async () => { root.render(createElement(Host)); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  const status = () => dom.document.querySelector(".agent-recipient-status");
  const click = async (el: MiniElement | undefined) => {
    await act(async () => { el!.dispatchEvent(new MiniEvent("click")); });
  };
  const toggleOf = (name: string): MiniElement | undefined => {
    const row = itemNamed(name)?.parentElement;
    return hasClass(row, "agent-recipient-row") ? row?.querySelector(".agent-recipient-toggle") ?? undefined : undefined;
  };
  const count = () => status()?.querySelector(".agent-recipient-count")?.textContent ?? null;
  return { status, click, toggleOf, count };
}

describe("the recipient count in the Agent list", () => {
  it("shows 1 of 3, 2 of 3 and 3 of 3 as agents are added, in a live status region", async () => {
    const list = await mount({ withRecipients: true });
    const status = list.status();
    expect(status?.getAttribute("role")).toBe("status");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    // One recipient: the chat's own agent, AgenC.
    expect(list.count()).toBe("1 of 3");
    expect(status?.querySelector(".agent-recipient-hint")).toBeNull();
    expect(hasClass(status, "is-limit")).toBe(false);
    // Two recipients: include Claude Code.
    const includeClaude = list.toggleOf("Claude Code");
    expect(includeClaude?.getAttribute("aria-label")).toBe("Include Claude Code");
    expect(includeClaude?.getAttribute("aria-checked")).toBe("false");
    await list.click(includeClaude);
    expect(list.count()).toBe("2 of 3");
    expect(list.status()?.querySelector(".agent-recipient-hint")).toBeNull();
    // Three recipients: include Codex. The count is current and the hint says how to make room.
    await list.click(list.toggleOf("Codex"));
    expect(list.count()).toBe("3 of 3");
    expect(hasClass(list.status(), "is-limit")).toBe(true);
    expect(list.status()?.querySelector(".agent-recipient-hint")?.textContent).toBe("Remove one to add another.");
  });

  it("at the limit disables the unselected toggles, keeps the selected ones enabled, and removal makes room again", async () => {
    const list = await mount({ withRecipients: true });
    await list.click(list.toggleOf("Claude Code"));
    await list.click(list.toggleOf("Codex"));
    expect(list.count()).toBe("3 of 3");
    // Selected agents can be removed; other agents cannot be added.
    expect(list.toggleOf("AgenC")?.hasAttribute("disabled")).toBe(false);
    expect(list.toggleOf("Claude Code")?.hasAttribute("disabled")).toBe(false);
    expect(list.toggleOf("Codex")?.hasAttribute("disabled")).toBe(false);
    expect(list.toggleOf("Grok Build")?.hasAttribute("disabled")).toBe(true);
    expect(list.toggleOf("Grok Build")?.getAttribute("aria-label")).toBe("Include Grok Build");
    // Removal at the limit: the count drops to two, the hint goes, and an unselected agent can be added again.
    const removeCodex = list.toggleOf("Codex");
    expect(removeCodex?.getAttribute("aria-label")).toBe("Remove Codex");
    await list.click(removeCodex);
    expect(list.count()).toBe("2 of 3");
    expect(list.status()?.querySelector(".agent-recipient-hint")).toBeNull();
    expect(hasClass(list.status(), "is-limit")).toBe(false);
    expect(list.toggleOf("Grok Build")?.hasAttribute("disabled")).toBe(false);
    // Room made: Grok Build can be added for a third recipient again.
    await list.click(list.toggleOf("Grok Build"));
    expect(list.count()).toBe("3 of 3");
    expect(list.toggleOf("Codex")?.hasAttribute("disabled")).toBe(true);
  });

  it("keeps disabled choices disabled, with no toggle for a blocked agent, and the active agent alone cannot be removed", async () => {
    const list = await mount({ withRecipients: true });
    // A missing agent stays a disabled choice and gets no include toggle.
    expect(itemNamed("Antigravity CLI")?.hasAttribute("disabled")).toBe(true);
    expect(list.toggleOf("Antigravity CLI")).toBeUndefined();
    // With AgenC alone selected, the active row has no remove toggle (existing removal rule).
    expect(list.toggleOf("AgenC")).toBeUndefined();
    // With two or more, the active row can be removed like any other.
    await list.click(list.toggleOf("Claude Code"));
    expect(list.toggleOf("AgenC")?.getAttribute("aria-label")).toBe("Remove AgenC");
  });

  it("the ordinary picker without recipient controls draws no count and no toggles", async () => {
    const list = await mount({ withRecipients: false });
    expect(list.status()).toBeNull();
    expect(dom.document.querySelectorAll(".agent-recipient-toggle").length).toBe(0);
    expect(dom.document.querySelectorAll(".agent-recipient-row").length).toBe(0);
    expect(dom.document.body.textContent).not.toContain("of 3");
    // The picker itself is unchanged: every offered agent, and a blocked one still disabled.
    expect(itemNamed("AgenC")?.hasAttribute("disabled")).toBe(false);
    expect(itemNamed("Claude Code")?.hasAttribute("disabled")).toBe(false);
    expect(itemNamed("Antigravity CLI")?.hasAttribute("disabled")).toBe(true);
  });

  it("works the same with the timeline switch off (aria-pressed toggles), the count still live", async () => {
    const list = await mount({ withRecipients: true, timeline: false });
    expect(list.count()).toBe("1 of 3");
    const includeClaude = list.toggleOf("Claude Code");
    expect(includeClaude?.getAttribute("aria-pressed")).toBe("false");
    await list.click(includeClaude);
    await list.click(list.toggleOf("Codex"));
    expect(list.count()).toBe("3 of 3");
    expect(list.status()?.querySelector(".agent-recipient-hint")?.textContent).toBe("Remove one to add another.");
    expect(list.toggleOf("Grok Build")?.hasAttribute("disabled")).toBe(true);
    await list.click(list.toggleOf("Claude Code"));
    expect(list.count()).toBe("2 of 3");
  });

  it("builds the count text for screen readers from the same words users read", async () => {
    // The status region holds the exact visible text: label, count and (at the limit) the hint.
    const list = await mount({ withRecipients: true });
    const text = () => list.status()?.textContent?.replace(/\s+/g, " ").trim();
    expect(text()).toBe("Recipients 1 of 3");
    await list.click(list.toggleOf("Claude Code"));
    expect(text()).toBe("Recipients 2 of 3");
    await list.click(list.toggleOf("Codex"));
    expect(text()).toBe("Recipients 3 of 3 Remove one to add another.");
  });
});
