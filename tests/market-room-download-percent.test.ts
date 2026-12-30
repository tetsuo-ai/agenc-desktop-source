import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentImageView, ImageProgress } from "../src/shared/agentRoomImage.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const MB = 1024 * 1024;
const image = (over: Partial<AgentImageView> = {}): AgentImageView =>
  ({ id: "codex", group: "codex", name: "Codex", installed: false, bytes: 200 * MB, have: 0, ...over });

let dom: MiniDom;
let stop = (): void => {};
let show: (view: AgentImageView) => Promise<void>;
const onAction = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  onAction.mockClear();
  dom = installMiniDom();
  const { AgentImageRow } = await import("../src/renderer/src/components/market/AgentImageRow.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop = () => root.unmount();
  show = (view) => act(async () => root.render(createElement(AgentImageRow, { image: view, inUse: false, busy: false, onAction })));
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const at = (received: number, total: number, phase: ImageProgress["phase"] = "downloading") => show(image({ progress: { phase, received, total } }));
const line = (): string => dom.document.querySelector(".setting-text")!.textContent.replace("Codex's room", "");
const status = (): string => dom.document.querySelector("[role=\"status\"]")!.textContent;
const bar = (): MiniElement | null => dom.document.querySelector("progress");
const press = async (label: string): Promise<void> => {
  await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
};

it.each([
  ["nothing yet", 0, 200 * MB, "Downloading 0 MB of 200 MB. 0%"],
  ["a part", 50 * MB, 200 * MB, "Downloading 50 MB of 200 MB. 25%"],
  ["a part that is not a whole percent", 29.9 * MB, 100 * MB, "Downloading 30 MB of 100 MB. 29%"],
  ["all but one byte", 200 * MB - 1, 200 * MB, "Downloading 200 MB of 200 MB. 99%"],
  ["everything", 200 * MB, 200 * MB, "Downloading 200 MB of 200 MB. 100%"],
  ["more than the total", 260 * MB, 200 * MB, "Downloading 260 MB of 200 MB. 100%"],
  ["less than nothing", -5 * MB, 200 * MB, "Downloading 1 MB of 200 MB. 0%"],
])("shows the percentage after the sizes: %s", async (_name, received, total, text) => {
  await at(received, total);
  expect(line()).toBe(text);
});

it("shows no percentage for a total that says nothing", async () => {
  for (const total of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    await at(5 * MB, total);
    expect(line(), String(total)).toBe("Downloading 5 MB. Total size unknown.");
    expect(line(), String(total)).not.toContain("%");
    // The bar stays, named and without a value of its own.
    expect(bar()?.getAttribute("aria-label")).toBe("Downloading Codex's room");
    expect(bar()?.hasAttribute("value")).toBe(false);
  }
});

it("keeps the progress bar named and the announced line as it was", async () => {
  await at(50 * MB, 200 * MB);
  expect(bar()?.getAttribute("aria-label")).toBe("Downloading Codex's room");
  expect(bar()?.getAttribute("max")).toBe(String(200 * MB));
  expect(status()).toBe("Downloading 50 MB of 200 MB.");
});

it.each([
  ["base", "Getting the base job room.", ["Cancel download"]],
  ["checking", "Checking the room files.", ["Cancel download"]],
  ["removing", "Removing the room files.", []],
] as const)("shows no bar and no percentage while the phase is %s", async (phase, text, buttons) => {
  await at(50 * MB, 200 * MB, phase);
  expect(line()).toBe(text);
  expect(status()).toBe(text);
  expect(bar()).toBeNull();
  expect(dom.document.querySelectorAll("button").map((node) => node.textContent)).toEqual(buttons);
});

it("keeps every action", async () => {
  await at(50 * MB, 200 * MB);
  await press("Cancel download");
  await show(image());
  await press("Download Codex's room (200 MB)");
  await show(image({ have: 50 * MB }));
  await press("Resume Codex's room (150 MB left)");
  await press("Discard partial download");
  await show(image({ installed: true }));
  await press("Remove Codex's room");
  expect(onAction.mock.calls).toEqual([["cancel"], ["download"], ["download"], ["remove"], ["remove"]]);
});
