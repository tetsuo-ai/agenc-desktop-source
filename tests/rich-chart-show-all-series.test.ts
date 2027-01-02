import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RichChart } from "../src/renderer/src/components/RichChart.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const stop: (() => void)[] = [];
let written: string[] = [];

beforeEach(() => {
  written = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal("cancelAnimationFrame", (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle));
});
afterEach(async () => {
  await act(async () => { stop.splice(0).forEach(unmount => unmount()); });
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const sales = { version: 1, kind: "category", title: "Sales", categories: ["Jan", "Feb"],
  series: [{ type: "bar", name: "North", data: [1, 2] }, { type: "bar", name: "South", data: [3, 4] }, { type: "line", name: "West", data: [5, 6] }] };

async function mount(...specs: object[]) {
  const dom = installMiniDom();
  dom.window.agenc = { clipboardWrite: async (text: string) => { written.push(text); } };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop.push(() => root.unmount());
  await act(async () => root.render(createElement("div", null,
    ...specs.map((spec, key) => createElement(RichChart, { key, source: JSON.stringify(spec) })))));
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  const figures = dom.document.querySelectorAll("figure");
  expect(figures).toHaveLength(specs.length);
  return figures;
}
const click = (node: MiniElement) => act(async () => {
  node.focus();
  node.dispatchEvent(new MiniEvent("click"));
});
const named = (figure: MiniElement, label: string) =>
  figure.querySelectorAll("button").find(button => button.textContent === label);
const legendButtons = (figure: MiniElement) => figure.querySelector(".rich-chart-legend")!.querySelectorAll("button");
const toggles = (figure: MiniElement) => legendButtons(figure).filter(button => button.getAttribute("aria-pressed") !== null);
const headerButtons = (figure: MiniElement) =>
  figure.querySelector(".rich-chart-actions")!.querySelectorAll("button").map(button => button.textContent.replace("Copied", "Copy CSV"));
const pressed = (figure: MiniElement) => toggles(figure).map(button => button.getAttribute("aria-pressed"));
const table = (figure: MiniElement) => figure.querySelector("table")!.textContent;
const copyCsv = async (figure: MiniElement) => {
  await click(figure.querySelectorAll("button").find(button => /^(Copy CSV|Copied)$/u.test(button.textContent))!);
  return written.at(-1)!;
};

it("restores several hidden series at once and clears the hover details", async () => {
  const [figure] = await mount(sales);
  expect(named(figure!, "Show all series")).toBeUndefined();
  await click(named(figure!, "Data")!);
  const fullTable = table(figure!);
  const fullCsv = await copyCsv(figure!);

  await click(toggles(figure!)[0]!);
  await click(toggles(figure!)[2]!);
  expect(pressed(figure!)).toEqual(["false", "true", "false"]);
  // The last visible series still cannot be hidden.
  await click(toggles(figure!)[1]!);
  expect(pressed(figure!)).toEqual(["false", "true", "false"]);
  expect(table(figure!)).toBe(fullTable);
  expect(await copyCsv(figure!)).toBe(fullCsv);

  await act(async () => { figure!.querySelector("svg")!.dispatchEvent(new MiniEvent("keydown", { key: "ArrowRight" })); });
  expect(figure!.querySelector(".rich-chart-tooltip")).not.toBeNull();
  expect(figure!.querySelector(".rich-chart-crosshair")).not.toBeNull();

  const showAll = named(figure!, "Show all series")!;
  // It ends the legend, after the series toggles. The right-aligned header gains nothing, so
  // Data and Copy CSV stay where they are and a second press cannot land on Copy CSV.
  expect(legendButtons(figure!).map(button => button.textContent)).toEqual(["North", "South", "West", "Show all series"]);
  expect(headerButtons(figure!)).toEqual(["Data", "Copy CSV"]);
  // A native button: Tab reaches it and Enter or Space presses it.
  expect([showAll.localName, showAll.getAttribute("type"), showAll.getAttribute("tabindex")]).toEqual(["button", "button", null]);
  await click(showAll);
  expect(pressed(figure!)).toEqual(["true", "true", "true"]);
  expect(named(figure!, "Show all series")).toBeUndefined();
  expect(figure!.querySelector(".rich-chart-tooltip")).toBeNull();
  expect(figure!.querySelector(".rich-chart-crosshair")).toBeNull();
  expect(figure!.ownerDocument!.activeElement).toBe(toggles(figure!)[0]);
  expect(table(figure!)).toBe(fullTable);
  expect(await copyCsv(figure!)).toBe(fullCsv);
});

it("hides the button again when a legend toggle restores the last hidden series", async () => {
  const [figure] = await mount(sales);
  await click(toggles(figure!)[1]!);
  expect(named(figure!, "Show all series")).toBeDefined();
  await click(toggles(figure!)[1]!);
  expect(named(figure!, "Show all series")).toBeUndefined();
});

it("keeps two charts independent", async () => {
  const [first, second] = await mount(sales, { ...sales, title: "Costs" });
  await click(toggles(first!)[0]!);
  expect(named(second!, "Show all series")).toBeUndefined();
  await click(toggles(second!)[1]!);
  await click(named(first!, "Show all series")!);
  expect(pressed(first!)).toEqual(["true", "true", "true"]);
  expect(pressed(second!)).toEqual(["true", "false", "true"]);
  expect(named(second!, "Show all series")).toBeDefined();
});

it("offers no button for a single series or a pie", async () => {
  const [single, pie] = await mount(
    { ...sales, series: [sales.series[0]] },
    { version: 1, kind: "pie", title: "Share", slices: [{ label: "A", value: 1 }, { label: "B", value: 2 }] });
  await click(toggles(single!)[0]!);
  expect(pressed(single!)).toEqual(["true"]);
  expect(toggles(pie!)).toEqual([]);
  expect([named(single!, "Show all series"), named(pie!, "Show all series")]).toEqual([undefined, undefined]);
});
