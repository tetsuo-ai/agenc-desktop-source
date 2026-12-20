import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sample = [
  "| **Name** | *Amount* | Note |",
  "| --- | --- | --- |",
  '| [Zulu](https://example.org/x) | **10** | `a, "b"` |',
  "| ~~Gamma~~ | 22 | =A1 |",
  "| Alpha | 2 | p\\|q |",
].join("\n");

async function mount(text: string, incremental = false) {
  const dom = installMiniDom();
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const clipboardWrite = vi.fn(async (_text: string) => {});
  dom.window.agenc = { timeline: true, clipboardWrite };
  // The mini DOM has no native dialog. Mirror the two methods the viewer uses.
  const create = dom.document.createElement.bind(dom.document);
  vi.spyOn(dom.document, "createElement").mockImplementation(tag => {
    const node = create(tag);
    if (tag === "dialog") Object.assign(node, {
      showModal() { node.setAttribute("open", ""); },
      close() { node.removeAttribute("open"); },
    });
    return node;
  });
  const { createRoot } = await import("react-dom/client");
  const { Markdown, TimelineAnswerContext } = await import("../src/renderer/src/components/Markdown.js");
  const host = dom.document.body.appendChild(create("div"));
  const root = createRoot(host as unknown as Element);
  await act(async () => {
    root.render(createElement(TimelineAnswerContext.Provider, { value: true }, createElement(Markdown, { text, incremental })));
  });
  return { dom, host, clipboardWrite, unmount: () => act(async () => root.unmount()) };
}

const click = (element: MiniElement) => act(async () => { element.dispatchEvent(new MiniEvent("click")); });

it.each([false, true])("copies plain cell text for each table independently (incremental %s)", async incremental => {
  const { host, clipboardWrite, unmount } = await mount(sample + "\n\n| | |\n| --- | --- |\n| @name |\n| x | y |", incremental);
  try {
    const controls = host.querySelectorAll(".md-table-actions");
    expect(controls.map(node => node.querySelectorAll("button").map(b => b.textContent))).toEqual([
      ["Copy CSV", "Open"], ["Copy CSV", "Open"],
    ]);
    await click(controls[0].querySelector("button")!);
    expect(clipboardWrite).toHaveBeenLastCalledWith([
      '"Name","Amount","Note"', '"Zulu","10","a, ""b"""', '"Gamma","22","\'=A1"', '"Alpha","2","p|q"',
    ].join("\r\n"));
    expect(controls[0].textContent).toContain("Copied");
    await click(controls[1].querySelector("button")!);
    expect(clipboardWrite).toHaveBeenLastCalledWith('"\'@name",""\r\n"x","y"');
  } finally { await unmount(); }
});

it("keeps literal code and full bare URLs and removes presentation marks", async () => {
  const { dom, clipboardWrite, unmount } = await mount([
    "| Name | Link |", "|---|---|", "| __one__ _two_ | https://example.org |",
    "| `__init__` | $a+b$ |",
  ].join("\n"));
  try {
    await click(buttonNamed(dom, "Copy CSV")!);
    expect(clipboardWrite).toHaveBeenCalledWith('"Name","Link"\r\n"one two","https://example.org"\r\n"__init__","a+b"');
  } finally { await unmount(); }
});

it("cycles native header buttons through both orders and the original, then returns focus on Escape", async () => {
  const { dom, host, clipboardWrite, unmount } = await mount(sample);
  try {
    const opener = buttonNamed(dom, "Open")!;
    await click(opener);
    const dialog = dom.document.querySelector("dialog[open]")!;
    const [name, amount] = dialog.querySelectorAll("th");
    const byAmount = amount.querySelector("button")!;
    const names = () => dialog.querySelector("tbody")!.querySelectorAll("tr").map(row => row.querySelector("td")!.textContent);
    const original = ["Zulu", "Gamma", "Alpha"];
    expect(names()).toEqual(original);
    await click(byAmount);
    expect(amount.getAttribute("aria-sort")).toBe("ascending");
    expect(names()).toEqual(["Alpha", "Zulu", "Gamma"]);
    await click(dialog.querySelector("button")!);
    expect(clipboardWrite.mock.calls[0][0].split("\r\n")[1]).toBe('"Alpha","2","p|q"');
    // A native button activates via click for an unhandled Enter or Space.
    byAmount.focus();
    for (const key of ["Enter", " "]) {
      const event = new MiniEvent("keydown", { key });
      byAmount.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      await click(byAmount);
      expect(names()).toEqual(key === "Enter" ? ["Gamma", "Zulu", "Alpha"] : original);
      expect(amount.getAttribute("aria-sort")).toBe(key === "Enter" ? "descending" : null);
    }
    await click(name.querySelector("button")!);
    expect(name.getAttribute("aria-sort")).toBe("ascending");
    expect(names()).toEqual(["Alpha", "Gamma", "Zulu"]);
    await act(async () => { byAmount.dispatchEvent(new MiniEvent("keydown", { key: "Escape" })); });
    expect(dom.document.querySelector("dialog")).toBeNull();
    expect(dom.document.activeElement).toBe(opener);
    expect(host.querySelector("tbody")!.querySelector("td")!.textContent).toBe("Zulu");
  } finally { await unmount(); }
});

it("orders quantities by value, keeps ties stable and missing cells last", async () => {
  const { sortedTableRows } = await import("../src/renderer/src/components/timeline/AnswerTable.js");
  const ascending = (values: string[]) => sortedTableRows(values.map(value => [value]), [true], {
    column: 0, direction: "ascending",
  }).flat();
  expect(ascending(["$1,000", "none", "$1.5", "−2", "1.50", ""])).toEqual(["−2", "$1.5", "1.50", "$1,000", "none", ""]);
  expect(ascending(["1h 3m", "400 ms", "1:00:00", "2s"])).toEqual(["400 ms", "2s", "1:00:00", "1h 3m"]);
  expect(ascending(["1 MB", "12 KiB", "900 KB", "42 B"])).toEqual(["42 B", "12 KiB", "900 KB", "1 MB"]);
  expect(ascending(["2/3", "25%", "1/8"])).toEqual(["1/8", "25%", "2/3"]);
});
