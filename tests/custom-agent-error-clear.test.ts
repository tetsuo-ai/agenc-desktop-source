/**
 * Settings > General > ACP agents: a failed "Add agent" leaves an alert, which
 * the next edit of either field takes away. The save call is a mock; no agent
 * is started and no command is run.
 */
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installMiniDom, MiniElement, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

let dom: MiniDom;
let root: Root;
const addAcpAgent = vi.fn();

afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

async function mount(timeline = true): Promise<void> {
  addAcpAgent.mockReset().mockResolvedValue({ ok: false, message: "Example failure." });
  dom = installMiniDom();
  dom.window.agenc = { timeline, addAcpAgent, outsideAgents: async () => ({ enabled: true, agents: [] }) };
  const { createRoot } = await import("react-dom/client");
  const { CustomAgentSettings } = await import("../src/renderer/src/components/CustomAgentSettings.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  root = createRoot(host as unknown as Element);
  await act(async () => root.render(createElement(CustomAgentSettings)));
}

type Field = "Agent name" | "ACP command";
const field = (label: Field): MiniElement => dom.document.querySelector(`input[aria-label="${label}"]`)!;
const alerts = (): string[] => dom.document.querySelectorAll('[role="alert"]').map(node => node.textContent);
const button = (): MiniElement => dom.document.querySelector("button")!;
const values = (): string[] => [field("Agent name").value, field("ACP command").value];

async function type(label: Field, value: string): Promise<void> {
  await act(async () => {
    field(label).value = value;
    field(label).dispatchEvent(new MiniEvent("input"));
  });
}
const submit = () => act(async () => {
  dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit"));
});
async function fill(): Promise<void> {
  await type("Agent name", "Example");
  await type("ACP command", "example --acp");
}

describe("the alert after a failed Add agent", () => {
  it.each([
    ["Agent name", "Example 2", ["Example 2", "example --acp"]],
    ["ACP command", "example --acp --v2", ["Example", "example --acp --v2"]],
  ] as const)("goes away on the next change to %s, keeping both values", async (label, next, kept) => {
    await mount();
    await fill();
    await submit();
    expect(alerts()).toEqual(["Example failure."]);
    expect(values()).toEqual(["Example", "example --acp"]);

    await type(label, next);
    expect(alerts()).toEqual([]);
    expect(values()).toEqual(kept);
    expect(addAcpAgent).toHaveBeenCalledTimes(1);
  });

  it("also goes away when the change empties a required field, and the button stays off", async () => {
    await mount();
    await fill();
    await submit();
    await type("ACP command", "   ");
    expect(alerts()).toEqual([]);
    expect(button().hasAttribute("disabled")).toBe(true);
    expect(addAcpAgent).toHaveBeenCalledTimes(1);
  });

  it("clears a thrown error too", async () => {
    await mount();
    addAcpAgent.mockRejectedValue(new Error("Example thrown."));
    await fill();
    await submit();
    expect(alerts()).toEqual(["Example thrown."]);
    await type("Agent name", "Example 2");
    expect(alerts()).toEqual([]);
  });

  it("comes back on a second failure, and only a submit saves", async () => {
    await mount();
    await fill();
    await submit();
    await type("Agent name", "Example 2");
    expect(addAcpAgent).toHaveBeenCalledTimes(1);

    addAcpAgent.mockResolvedValue({ ok: false, message: "Second failure." });
    await submit();
    expect(alerts()).toEqual(["Second failure."]);
    await type("ACP command", "example --acp --v2");
    expect(alerts()).toEqual([]);
    expect(addAcpAgent.mock.calls).toEqual([["Example", "example --acp"], ["Example 2", "example --acp"]]);
  });

  it("still shows a failure that arrives after an edit made while saving", async () => {
    await mount();
    let answer!: (result: { ok: false; message: string }) => void;
    addAcpAgent.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    await fill();
    await submit();
    expect(button().hasAttribute("disabled")).toBe(true);
    await type("Agent name", "Example 2");
    expect(button().hasAttribute("disabled")).toBe(true);

    await act(async () => answer({ ok: false, message: "Late failure." }));
    expect(alerts()).toEqual(["Late failure."]);
    expect(values()).toEqual(["Example 2", "example --acp"]);
    expect(button().hasAttribute("disabled")).toBe(false);
    expect(addAcpAgent).toHaveBeenCalledTimes(1);

    await type("ACP command", "example --acp --v2");
    expect(alerts()).toEqual([]);
  });

  it("leaves the length limits as they were", async () => {
    await mount();
    expect(field("Agent name").getAttribute("maxlength")).toBe("48");
    expect(field("ACP command").getAttribute("maxlength")).toBe("2048");
    expect(button().hasAttribute("disabled")).toBe(true);
  });

  it("has no form with the Timeline switch off, as before", async () => {
    await mount(false);
    expect(dom.document.querySelector("form")).toBeNull();
  });
});
