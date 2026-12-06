import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  clampPromptPreviewTop,
  nearestPromptMarkerIndex,
  PromptNavigationRail,
  promptPreviewTop,
  type PromptNavigationItem,
} from "../src/renderer/src/components/PromptNavigationRail.js";

const items: readonly PromptNavigationItem[] = [
  { id: "one", label: "First prompt", preview: "First answer" },
  { id: "two", label: "Second prompt" },
  { id: "three", label: "Third prompt", preview: "Third answer" },
  { id: "four", label: "Fourth prompt", preview: "Fourth answer" },
  { id: "five", label: "Fifth prompt", preview: "Fifth answer" },
];

describe("PromptNavigationRail", () => {
  it("finds the nearest marker while scrubbing through gaps", () => {
    expect(nearestPromptMarkerIndex(23, [10, 30, 50])).toBe(1);
    expect(nearestPromptMarkerIndex(44, [10, 30, 50])).toBe(2);
    expect(nearestPromptMarkerIndex(Number.NaN, [10])).toBeNull();
    expect(nearestPromptMarkerIndex(20, [])).toBeNull();
  });

  it("positions a preview at the marker center in rail coordinates", () => {
    expect(promptPreviewTop(140, 20, 100)).toBe(50);
    expect(clampPromptPreviewTop(8, 0, 500, 120, 12)).toBe(72);
    expect(clampPromptPreviewTop(492, 0, 500, 120, 12)).toBe(428);
    expect(clampPromptPreviewTop(250, 0, 500, 120, 12)).toBe(250);
  });

  it("stays hidden until there are at least four prompts", () => {
    const markup = renderToStaticMarkup(
      createElement(PromptNavigationRail, {
        items: items.slice(0, 3),
        activeIds: new Set(),
        visible: true,
        onNavigate: vi.fn(),
      }),
    );
    expect(markup).toBe("");
  });

  it("renders an accessible marker nav with externally stylable hooks", () => {
    const markup = renderToStaticMarkup(
      createElement(PromptNavigationRail, {
        items: items.slice(0, 4),
        activeIds: new Set(["two"]),
        visible: true,
        onNavigate: vi.fn(),
      }),
    );
    expect(markup).toContain('aria-label="User messages"');
    expect(markup).toContain('class="prompt-navigation-list"');
    expect(markup.match(/class="prompt-navigation-marker"/g)).toHaveLength(4);
    expect(markup).toContain('data-prompt-id="two"');
    expect(markup).toContain('aria-current="location"');
    expect(markup).toContain('data-active="true"');
    expect(markup).toContain('aria-label="Go to user message 2: Second prompt"');
    expect(markup.match(/class="prompt-navigation-marker-symbol"/g)).toHaveLength(4);
    expect(markup.match(/<svg\b/g)).toHaveLength(4);
    expect(markup.match(/stroke-width="1\.5"/g)).toHaveLength(4);
    expect(markup.match(/stroke-linecap="round"/g)).toHaveLength(4);
    expect(markup).toContain('style="--prompt-count:4"');
    expect(markup).not.toContain("prompt-navigation-marker-number");
    expect(markup).not.toContain("--prompt-marker-scale");
  });

  it("keeps every dense-history prompt addressable with its complete accessible label", () => {
    const denseItems = Array.from({ length: 200 }, (_, index) => ({
      id: `dense-${index + 1}`,
      label: `Prompt ${index + 1}`,
    }));
    const markup = renderToStaticMarkup(
      createElement(PromptNavigationRail, {
        items: denseItems,
        activeIds: new Set(["dense-200"]),
        visible: true,
        onNavigate: vi.fn(),
      }),
    );
    expect(markup.match(/class="prompt-navigation-marker"/g)).toHaveLength(200);
    expect(markup).toContain('style="--prompt-count:200"');
    expect(markup).toContain('aria-label="Go to user message 1: Prompt 1"');
    expect(markup).toContain('aria-label="Go to user message 200: Prompt 200"');
    expect(markup).toContain('data-prompt-id="dense-200"');
    expect(markup).toContain('aria-current="location"');
    expect(markup).not.toContain("prompt-navigation-marker-number");
  });
});
