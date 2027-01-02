import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MiniElement, MiniEvent, buttonNamed, installMiniDom, type MiniDom } from "./helpers/mini-dom.js";

// The tab strips record that their indicator is measured; the mini DOM has no `dataset`.
if (!("dataset" in MiniElement.prototype)) {
  Object.defineProperty(MiniElement.prototype, "dataset", { configurable: true, value: {} });
}

const SNAPSHOT = { plugins: [], skills: [], apps: [], mcps: [], marketplaces: [] };
type Pane = { initialManagerTab: "plugins" | null };

let dom: MiniDom;
let act: typeof import("react").act;
let roots: import("react-dom/client").Root[];
let mount: (pane: Pane) => Promise<MiniElement>;

beforeEach(async () => {
  vi.resetModules();
  dom = installMiniDom();
  roots = [];
  const React = await import("react");
  act = React.act;
  const { createRoot } = await import("react-dom/client");
  const { PluginsPane } = await import("../src/renderer/src/components/plugins/PluginsPane.js");
  mount = async ({ initialManagerTab }) => {
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    roots.push(root);
    await act(async () => {
      root.render(React.createElement(PluginsPane, {
        initialSnapshot: SNAPSHOT, initialManagerTab, actions: { refresh: async () => SNAPSHOT } as never,
      }));
    });
    return container;
  };
}, 60_000);

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

// React sets an input's type as a property here, so the field is found through its label.
// Focus is compared as a boolean: printing two mini DOM nodes on failure exhausts the heap.
const field = (pane: MiniElement) => pane.querySelector("label.plugin-search")!.querySelector("input")!;
const clearButton = (pane: MiniElement) => pane.querySelector('button[aria-label="Clear search"]');
const tab = (pane: MiniElement, start: string) =>
  pane.querySelectorAll('button[role="tab"]').find(node => node.textContent.startsWith(start))!;
const selectedTabs = (pane: MiniElement) =>
  pane.querySelectorAll('button[aria-selected="true"]').map(node => node.textContent);
const pressedFilters = (pane: MiniElement) =>
  pane.querySelectorAll('button[aria-pressed="true"]').map(node => node.textContent);
async function click(node: MiniElement) {
  await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
}
async function type(input: MiniElement, text: string) {
  await act(async () => { input.value = text; input.dispatchEvent(new MiniEvent("input")); });
}

const MODES = [
  { mode: "browse", pane: { initialManagerTab: null }, other: "Skills" },
  { mode: "compact manager", pane: { initialManagerTab: "plugins" as const }, other: "Skills" },
];

describe.each(MODES)("Clear search in $mode mode", ({ pane: props, other }) => {
  it("does not take focus on the first render", async () => {
    const pane = await mount(props);
    expect(dom.document.activeElement === dom.document.body).toBe(true);
    expect(clearButton(pane)).toBeNull();
  });

  // A native button turns Enter and Space into a click while it holds focus; a pointer press clicks it from anywhere.
  it.each(["keyboard", "pointer"])("focuses the same field after %s clearing, so the next word goes there", async how => {
    const pane = await mount(props);
    const input = field(pane);
    await type(input, "calendar");
    const clear = clearButton(pane)!;
    expect(clear.localName).toBe("button");
    expect(clear.getAttribute("type")).toBe("button");
    if (how === "keyboard") clear.focus();
    await click(clear);
    expect(field(pane)).toBe(input);
    expect(input.value).toBe("");
    expect(clearButton(pane)).toBeNull();
    expect(dom.document.activeElement === input).toBe(true);
    await type(dom.document.activeElement, "mail");
    expect(field(pane).value).toBe("mail");
  });

  it("keeps the current tab", async () => {
    const pane = await mount(props);
    await click(tab(pane, other));
    const tabs = selectedTabs(pane);
    expect(tabs.join(" ")).toContain(other);
    await type(field(pane), "calendar");
    await click(clearButton(pane)!);
    expect(selectedTabs(pane)).toEqual(tabs);
  });

  it("leaves focus alone when a tab change resets the query", async () => {
    const pane = await mount(props);
    await type(field(pane), "calendar");
    const next = tab(pane, other);
    next.focus();
    await click(next);
    expect(field(pane).value).toBe("");
    expect(dom.document.activeElement === next).toBe(true);
  });
});

// Only browse mode has filters; "Personal" is not the default on Plugins, "System" is not the default on Skills.
it.each([["Plugins", "Personal"], ["Skills", "System"]])("keeps the %s filter in browse mode", async (section, scope) => {
  const pane = await mount({ initialManagerTab: null });
  await click(tab(pane, section));
  await click(buttonNamed(dom, scope)!);
  expect(pressedFilters(pane)).toEqual([scope]);
  await type(field(pane), "calendar");
  await click(clearButton(pane)!);
  expect(selectedTabs(pane).join(" ")).toContain(section);
  expect(pressedFilters(pane)).toEqual([scope]);
});

it("focuses only the field whose button was used when two are rendered", async () => {
  const browse = await mount({ initialManagerTab: null });
  const manager = await mount({ initialManagerTab: "plugins" });
  await type(field(browse), "calendar");
  await type(field(manager), "mail");
  await click(clearButton(manager)!);
  expect(dom.document.activeElement === field(manager)).toBe(true);
  expect(field(manager).value).toBe("");
  expect(field(browse).value).toBe("calendar");
  await click(clearButton(browse)!);
  expect(dom.document.activeElement === field(browse)).toBe(true);
});
