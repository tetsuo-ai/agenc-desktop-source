import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => vi.unstubAllGlobals());

it.each([[false, false], [true, false], [false, true], [true, true]])(
  "toggles only one fence (default wrap %s, incremental %s)", async (initial, incremental) => {
    const dom = installMiniDom();
    Object.assign(dom.document, { compatMode: "CSS1Compat" });
    dom.window.agenc = { timeline: true };
    const classes = initial ? "code-linenos code-wrap" : "code-linenos";
    dom.document.documentElement.setAttribute("class", classes);
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { userAgent: "test", clipboard: { writeText } });
    const { createRoot } = await import("react-dom/client");
    const { Markdown, TimelineAnswerContext } = await import("../src/renderer/src/components/Markdown.js");
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    const code = "const a = '" + "x".repeat(200) + "';\n\n  console.log(a);";
    const text = "```js\n" + code + "\n```\n\n```\nsecond\n```";
    try {
      await act(async () => {
        root.render(createElement(TimelineAnswerContext.Provider, { value: true }, createElement(Markdown, { text, incremental })));
      });
      const blocks = container.querySelectorAll(".code-block");
      expect(blocks).toHaveLength(2);
      const buttons = blocks.map(block => block.querySelector(".code-header")!.querySelector(".code-wrap-toggle")!);
      const states = () => buttons.map(button => button.getAttribute("aria-pressed"));
      expect(states()).toEqual([String(initial), String(initial)]);
      await act(async () => { buttons[0]!.dispatchEvent(new MiniEvent("click")); });
      expect(states()).toEqual([String(!initial), String(initial)]);
      expect(blocks.map(block => block.getAttribute("data-wrap"))).toEqual(states());
      expect(dom.document.documentElement.getAttribute("class")).toBe(classes);
      expect(blocks[0]!.querySelectorAll(".code-line")).toHaveLength(3);
      await act(async () => { blocks[0]!.querySelector(".code-copy")!.dispatchEvent(new MiniEvent("click")); });
      expect(writeText).toHaveBeenCalledExactlyOnceWith(code);
      await act(async () => { buttons[0]!.dispatchEvent(new MiniEvent("click")); });
      expect(states()).toEqual([String(initial), String(initial)]);
    } finally {
      await act(async () => root.unmount());
    }
  });
