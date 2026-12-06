/**
 * Animations that run for as long as a session is active. The live-session
 * pulse and the caret blink animate compositable properties only, so the
 * compositor drives them (2 to 3 paints per 8 s with either one running).
 * The "agents working" sheen is a background-position sweep clipped to its
 * glyphs; the compositor cannot run that, and promoting the button to its
 * own layer measured worse (paint 296 to 350 ms per 8 s against 140 to 263
 * without, next to a heavy sibling display list), so it stays a plain label.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const styles = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
const composer = readFileSync(new URL("../src/renderer/src/components/Composer.tsx", import.meta.url), "utf8");
const caret = readFileSync(new URL("../src/renderer/src/components/ComposerCaret.tsx", import.meta.url), "utf8");

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A standalone rule: the selector opens the block itself, not as the tail
  // of a comma-separated selector list.
  const match = styles.match(new RegExp(`(?<!,)\\n${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

function keyframeProperties(name: string): string[] {
  const match = styles.match(new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?)\\n\\}`));
  expect(match, `missing @keyframes ${name}`).not.toBeNull();
  return [...match![1]!.matchAll(/^\s+([a-z-]+):/gm)].map((entry) => entry[1]!);
}

describe("always-on animations stay compositor-driven", () => {
  it("pulses the live session dot with compositable properties only", () => {
    // A running Goal's stage dot is the same live dot, on the input.
    for (const selector of [".app-sidebar .session-status.running", ".app-sidebar .session-status.needs-input", ".goal-stage-mark"]) {
      expect(declarations(selector)).toContain("animation: dot-pulse");
    }
    expect(new Set(keyframeProperties("dot-pulse"))).toEqual(new Set(["opacity", "transform"]));
  });

  it("turns the update card's light with a transform, and holds it still for reduced motion", () => {
    expect(declarations(".app-sidebar .sidebar-update-card-light::before")).toContain("animation: sidebar-update-light 3.6s linear infinite");
    expect(new Set(keyframeProperties("sidebar-update-light"))).toEqual(new Set(["transform"]));
    expect(styles).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.app-sidebar \.sidebar-update-card-light \{ display: none; \}/);
  });

  it("blinks the composer caret with an opacity-only pulse and moves it with transforms", () => {
    expect(caret).toMatch(/caret\.animate\(\s*\[\{ opacity: 1 \}, \{ opacity: \.28 \}, \{ opacity: 1 \}\]/);
    expect(caret).toContain("caret.style.transform = `translate(${x}px, ${y}px)`");
    expect(declarations(".composer-caret")).toContain("transition: transform");
  });

  it("leaves the agents-working sheen a plain label rather than a forced layer", () => {
    const rule = declarations(".agents-working");
    expect(rule).toContain("animation: agents-working-sheen");
    expect(rule).not.toContain("will-change");
    // Reduced motion still switches the sheen off entirely.
    expect(styles).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.agents-working\s*\{[^}]*animation: none/);
  });
});

describe("the composer grows without measuring", () => {
  it("lets the textarea size itself to its draft up to the cap", () => {
    const rule = declarations(".composer textarea");
    expect(rule).toContain("field-sizing: content");
    expect(rule).toContain("max-height: 220px");
    // The overlay that paints the text keeps the same cap so the two layers agree.
    expect(declarations(".composer-input-stack .composer-highlight")).toContain("max-height: 220px");
  });

  it("no longer writes a measured height on every keystroke", () => {
    expect(composer).not.toMatch(/style\.height\s*=/);
    expect(composer).not.toContain("autosize");
  });
});
