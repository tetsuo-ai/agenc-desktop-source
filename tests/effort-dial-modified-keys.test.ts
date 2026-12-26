import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { effortLevelsFor } from "../src/renderer/src/effort.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const MODEL = "gpt-5";
const ALL_KEYS = ["ArrowRight", "ArrowUp", "ArrowLeft", "ArrowDown", "Home", "End"];
const MODIFIERS = ["ctrlKey", "metaKey", "shiftKey", "altKey"] as const;
type Held = Partial<Record<(typeof MODIFIERS)[number], boolean>>;

let dom: MiniDom;
let stop = (): void => {};
/** Shows the dial at a level with its card open. */
let show: (value: string) => Promise<void>;
const onPick = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  onPick.mockClear();
  dom = installMiniDom();
  const { EffortDial } = await import("../src/renderer/src/components/EffortDial.js");
  const { createRoot } = await import("react-dom/client");
  const host = dom.document.createElement("div");
  dom.document.body.appendChild(host);
  const root = createRoot(host as unknown as Element);
  stop = () => root.unmount();
  show = async (value) => {
    await act(async () => root.render(createElement(EffortDial, { model: MODEL, value, onPick })));
    if (dom.document.querySelector(".effort-slider") !== null) return;
    await act(async () => { dom.document.querySelector("button.effort-dial")!.dispatchEvent(new MiniEvent("click")); });
  };
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const slider = (): MiniElement => dom.document.querySelector(".effort-slider")!;
const send = async (target: MiniElement, type: string, init: Record<string, unknown> = {}): Promise<MiniEvent> => {
  const event = Object.assign(new MiniEvent(type), init);
  await act(async () => { target.dispatchEvent(event); });
  return event;
};
/** Presses a key on the slider and says whether the slider consumed it. */
const press = async (key: string, held: Held = {}): Promise<boolean> =>
  (await send(slider(), "keydown", { key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held })).defaultPrevented;

it("runs on a model with four levels", () => {
  expect(effortLevelsFor(MODEL).map((level) => level.value)).toEqual(["minimal", "low", "medium", "high"]);
});

it.each(MODIFIERS)("leaves the arrows, Home and End alone while %s is held", async (modifier) => {
  await show("low");
  for (const key of ALL_KEYS) expect(await press(key, { [modifier]: true }), key).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

it("leaves two modifiers held together alone", async () => {
  await show("low");
  for (const key of ALL_KEYS) expect(await press(key, { ctrlKey: true, shiftKey: true }), key).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

it.each([
  ["ArrowRight", "medium"],
  ["ArrowUp", "medium"],
  ["ArrowLeft", "minimal"],
  ["ArrowDown", "minimal"],
  ["Home", "minimal"],
  ["End", "high"],
])("still picks with a plain %s", async (key, picked) => {
  await show("low");
  expect(await press(key)).toBe(true);
  expect(onPick.mock.calls).toEqual([[picked]]);
});

it("stays on the first and the last level at the ends", async () => {
  await show("high");
  for (const key of ["ArrowRight", "ArrowUp"]) expect(await press(key)).toBe(true);
  expect(onPick.mock.calls).toEqual([["high"], ["high"]]);
  onPick.mockClear();
  await show("minimal");
  for (const key of ["ArrowLeft", "ArrowDown"]) expect(await press(key)).toBe(true);
  expect(onPick.mock.calls).toEqual([["minimal"], ["minimal"]]);
  // A modifier changes nothing at an end either.
  onPick.mockClear();
  expect(await press("ArrowLeft", { altKey: true })).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

it("ignores other keys as before", async () => {
  await show("low");
  for (const key of ["a", "Tab", "PageUp"]) expect(await press(key)).toBe(false);
  expect(onPick).not.toHaveBeenCalled();
});

it("still picks with the pointer, on the rail and on a dot", async () => {
  await show("low");
  const rail = Object.assign(slider(), {
    setPointerCapture() {},
    releasePointerCapture() {},
    // 10px of inset on both sides leaves 300px for three steps.
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 320, bottom: 20, width: 320, height: 20, x: 0, y: 0 }),
  });
  // A modifier held down makes no difference to the pointer.
  await send(rail, "pointerdown", { clientX: 310, pointerId: 1, shiftKey: true });
  await send(rail, "pointermove", { clientX: 210, pointerId: 1 });
  await send(rail, "pointerup", { clientX: 210, pointerId: 1 });
  await send(rail, "pointermove", { clientX: 10, pointerId: 1 });
  expect(onPick.mock.calls).toEqual([["high"], ["medium"]]);
  onPick.mockClear();
  await send(dom.document.querySelectorAll("button.effort-dot")[0]!, "click");
  expect(onPick.mock.calls).toEqual([["minimal"]]);
});
