import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const transcript = readFileSync(
  new URL("../src/renderer/src/components/Transcript.tsx", import.meta.url),
  "utf8",
);
const rail = readFileSync(
  new URL(
    "../src/renderer/src/components/PromptNavigationRail.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

describe("prompt navigation visual contract", () => {
  it("fits dense histories into a compact gutter with adaptive marker rows", () => {
    expect(styles).toMatch(
      /\.prompt-navigation-rail\s*\{[^}]*top:\s*50%[^}]*left:\s*16px[^}]*width:\s*24px[^}]*max-height:\s*min\(70vh, 640px\)/s,
    );
    expect(styles).toMatch(
      /--prompt-marker-step:\s*clamp\(\s*2px,\s*calc\(\(min\(70vh, 640px\) - 16px\) \/ var\(--prompt-count\)\),\s*10px\s*\)/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-list\s*\{[^}]*padding:\s*8px 0/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-marker-track\s*\{[^}]*flex:\s*0 0 var\(--prompt-marker-step\)[^}]*height:\s*var\(--prompt-marker-step\)/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-marker\s*\{[^}]*width:\s*24px[^}]*height:\s*var\(--prompt-marker-step\)/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-marker-symbol\s*\{[^}]*width:\s*6px[^}]*height:\s*2px/s,
    );
    expect(rail).not.toContain("promptMarkerWidth");
    expect(styles).not.toContain("--prompt-marker-scale");
  });

  it("widens neutral horizontal strokes for active and focal markers", () => {
    const railStyles = styles.slice(
      styles.indexOf(".prompt-navigation-rail {"),
      styles.indexOf(".prompt-navigation-preview {"),
    );
    expect(railStyles).not.toContain("--brand");
    expect(railStyles).not.toContain("rotate(");
    expect(railStyles).not.toContain("prompt-navigation-marker::before");
    expect(railStyles).not.toContain("prompt-navigation-marker-number");
    expect(styles).toMatch(
      /\.prompt-navigation-marker\[data-active="true"\] \.prompt-navigation-marker-symbol\s*\{[^}]*width:\s*9px/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-marker:is\(\[data-focal="true"\], :hover, :focus-visible\) \.prompt-navigation-marker-symbol\s*\{[^}]*width:\s*12px/s,
    );
    expect(rail).not.toContain('className="prompt-navigation-marker-number"');
    expect(rail).toContain('strokeLinecap="round"');
    expect(rail).toContain('strokeWidth="1.5"');
  });

  it("adds message position to the existing hover preview", () => {
    expect(styles).toMatch(
      /\.prompt-navigation-preview\s*\{[^}]*left:\s*30px[^}]*width:\s*320px/s,
    );
    expect(styles).toMatch(
      /\.prompt-navigation-preview-title\s*\{[^}]*font-size:\s*13px[^}]*line-height:\s*20px/s,
    );
    expect(rail).toContain("PROMPT_NAVIGATION_PREVIEW_DELAY_MS = 150");
    expect(rail).toContain("prompt-navigation-preview-position");
    expect(rail).toContain("prompt-navigation-preview-skeleton");
  });

  it("navigates and highlights with the same smooth timing", () => {
    expect(rail).toContain('rootMargin: "-16px 0px 0px 0px"');
    expect(rail).toContain("setPromptRailVisible(gutter >= 48)");
    expect(transcript).toMatch(
      /target\.scrollIntoView\(\{[\s\S]*?behavior:\s*behavior === "smooth" \? "smooth" : "auto"[\s\S]*?block:\s*"start"/,
    );
    expect(transcript).toContain("stickRef.current = false");
    expect(transcript).toContain("duration: reducedMotion ? 0 : 1400");
    expect(transcript).toContain(
      'easing: "cubic-bezier(0.23, 1, 0.32, 1)"',
    );
  });

  it("removes decorative motion when the OS requests it", () => {
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.prompt-navigation-marker-symbol\s*\{\s*transition-duration:\s*0ms/,
    );
  });
});
