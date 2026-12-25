import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../tests/helpers/mini-dom.js";
import {
  DIAGRAM_KEYBOARD_HELP,
  RichDiagram,
  diagramZoomKeyAction,
  nextDiagramZoom,
} from "./RichDiagram.js";

const SOURCE = "graph LR; A[Start]-->B{Check}; B-->|Yes|C[Done]; B-->|No|D[Retry]";

function viewportTags(html: string): string[] {
  return html.match(/<div class="rich-diagram-viewport"[^>]*>/g) ?? [];
}

describe("diagram keyboard zoom", () => {
  it("maps plus, equals, minus and zero to zoom in, zoom out and Fit", () => {
    expect(diagramZoomKeyAction({ key: "+" })).toBe("in");
    expect(diagramZoomKeyAction({ key: "=" })).toBe("in");
    expect(diagramZoomKeyAction({ key: "-", shiftKey: false } as { key: string })).toBe("out");
    expect(diagramZoomKeyAction({ key: "0" })).toBe("fit");
    // Shift is needed to type "+" on many layouts, so it is not treated as a modifier.
    expect(diagramZoomKeyAction({ key: "+", shiftKey: true } as { key: string })).toBe("in");
  });

  it("ignores browser zoom shortcuts, modifier combinations and arrow scrolling keys", () => {
    for (const key of ["+", "=", "-", "0"]) {
      expect(diagramZoomKeyAction({ key, ctrlKey: true })).toBeNull();
      expect(diagramZoomKeyAction({ key, metaKey: true })).toBeNull();
      expect(diagramZoomKeyAction({ key, altKey: true })).toBeNull();
    }
    for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageDown", " ", "Enter", "_", "1"]) {
      expect(diagramZoomKeyAction({ key })).toBeNull();
    }
  });

  it("reuses the button zoom steps and bounds at the top and bottom", () => {
    expect(nextDiagramZoom("fit", 0.6, true)).toBe(0.75);
    expect(nextDiagramZoom(1, 0.6, true)).toBe(1.25);
    expect(nextDiagramZoom(3, 0.6, true)).toBe(3);
    expect(nextDiagramZoom(1.25, 0.6, false)).toBe(1);
    // Zooming out to or below the fitted scale returns to Fit.
    expect(nextDiagramZoom(0.75, 0.6, false)).toBe("fit");
    expect(nextDiagramZoom("fit", 0.6, false)).toBe("fit");
    expect(nextDiagramZoom(0.1, 0.05, false)).toBe("fit");
  });

  it("makes the viewport focusable and advertises the keys in accessible help", () => {
    const html = renderToStaticMarkup(createElement(RichDiagram, { source: SOURCE }));
    const [viewport] = viewportTags(html);
    expect(viewport).toBeDefined();
    expect(viewport).toContain('tabindex="0"');
    expect(viewport).toContain('aria-keyshortcuts="+ = - 0"');
    const describedBy = /aria-describedby="([^"]+)"/.exec(viewport ?? "")?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain('<span id="' + describedBy + '" class="visually-hidden">' + DIAGRAM_KEYBOARD_HELP + "</span>");
    expect(DIAGRAM_KEYBOARD_HELP).toMatch(/plus or equals/);
    expect(DIAGRAM_KEYBOARD_HELP).toMatch(/minus/);
    expect(DIAGRAM_KEYBOARD_HELP).toMatch(/zero/);
    // Existing controls stay.
    expect(html).toContain('aria-label="Fit diagram to view"');
    expect(html).toContain('aria-label="Zoom in diagram"');
    expect(html).toContain('aria-label="Zoom out diagram"');
  });

  it("gives two diagrams independent viewports and help ids", () => {
    const html = renderToStaticMarkup(createElement("div", null,
      createElement(RichDiagram, { source: SOURCE }),
      createElement(RichDiagram, { source: "graph TD; X-->Y" }),
    ));
    const tags = viewportTags(html);
    expect(tags).toHaveLength(2);
    const ids = tags.map((tag) => /aria-describedby="([^"]+)"/.exec(tag)?.[1]);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
    for (const id of ids) expect(html).toContain('<span id="' + id + '"');
  });

  it("adds no keyboard viewport or help to the unsupported source fallback", () => {
    const html = renderToStaticMarkup(createElement(RichDiagram, { source: "sequenceDiagram" }));
    expect(html).toContain("Diagram preview unavailable");
    expect(viewportTags(html)).toHaveLength(0);
    expect(html).not.toContain(DIAGRAM_KEYBOARD_HELP);
    expect(html).not.toContain("aria-keyshortcuts");
  });
});

describe("diagram keyboard Fit scroll reset", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("resets viewport scrollLeft and scrollTop when the focused Fit shortcut is pressed", async () => {
    vi.resetModules();
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { RichDiagram: Diagram } = await import("./RichDiagram.js");
    const container = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(container as unknown as Element);
    try {
      await act(async () => { root.render(createElement(Diagram, { source: SOURCE })); });
      const viewport = dom.document.querySelector(".rich-diagram-viewport");
      const zoomIn = dom.document.querySelector('[aria-label="Zoom in diagram"]');
      expect(viewport).toBeTruthy();
      expect(zoomIn).toBeTruthy();
      await act(async () => { zoomIn!.dispatchEvent(new MiniEvent("click")); });
      expect(dom.document.querySelector(".rich-diagram-zoom-status")?.textContent).not.toBe("Fitted");

      const scrolled = viewport as typeof viewport & { scrollLeft: number; scrollTop: number };
      scrolled.scrollLeft = 140;
      scrolled.scrollTop = 90;
      expect(scrolled.scrollLeft).toBe(140);
      expect(scrolled.scrollTop).toBe(90);

      viewport!.focus();
      await act(async () => { viewport!.dispatchEvent(new MiniEvent("keydown", { key: "0" })); });

      expect(scrolled.scrollLeft).toBe(0);
      expect(scrolled.scrollTop).toBe(0);
      expect(dom.document.querySelector(".rich-diagram-zoom-status")?.textContent).toBe("Fitted");
    } finally {
      await act(async () => { root.unmount(); });
    }
  });
});
