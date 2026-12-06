import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { jumpLiftForSheet } from "../src/renderer/src/components/Transcript.js";

const transcript = readFileSync(
  new URL(
    "../src/renderer/src/components/Transcript.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("jump to latest control", () => {
  it("stays inside the transcript zone instead of measuring only the composer", () => {
    expect(transcript).not.toContain("useComposerSheetBox(atBottom)");
    expect(transcript).not.toContain("bottom: composerBox.bottom + 8");

    const jump = transcript.indexOf('className={`jump-bottom');
    expect(jump).toBeGreaterThanOrEqual(0);
    expect(transcript.slice(Math.max(0, jump - 500), jump)).not.toContain(
      "createPortal(",
    );
    expect(transcript).toContain('"--jump-lift"');
    expect(transcript).toContain(".git-rail-sheet");
    expect(transcript).toContain("new ResizeObserver(measure)");
    expect(transcript).toContain('addEventListener("animationstart"');
    expect(transcript).toContain('type="button"');
    expect(transcript).toContain('aria-label="Jump to the latest message"');
  });

  it("uses the compact app-control geometry and the measured sheet overlap", () => {
    const jump = declarations(".jump-bottom");
    expect(jump).toContain("position: absolute");
    expect(jump).toContain("bottom: calc(var(--jump-lift, 0px) + 2px)");
    expect(jump).toContain("width: 28px");
    expect(jump).toContain("height: 28px");
    expect(jump).toContain("margin-left: -14px");

    expect(transcript).toMatch(
      /<svg[^>]*width="12"[^>]*height="12"[^>]*>[\s\S]*?strokeWidth="1\.8"/,
    );
  });

  it("preserves the same gap for portalled sheets without double lifting", () => {
    expect(jumpLiftForSheet(758, Number.POSITIVE_INFINITY)).toBe(0);
    expect(jumpLiftForSheet(758, 633)).toBe(135);
    expect(jumpLiftForSheet(601, 633)).toBe(0);
  });
});

describe("sheet measurement cost while streaming", () => {
  const effect = transcript.slice(
    transcript.indexOf("const sheetSelector = \".goal-stage-line, .perm-sheet\";"),
    transcript.indexOf("window.clearInterval(timer);"),
  );

  it("ignores mutations inside the scroller, where streaming commits land", () => {
    // Each measure forces layout; a streaming commit cannot move a sheet.
    expect(effect).toMatch(
      /new MutationObserver\(\(records\) => \{\s*if \(records\.every\(\(record\) => container\.contains\(record\.target\)\)\) return;\s*scheduleMeasure\(\);/,
    );
    expect(effect).not.toContain("new MutationObserver(measure)");
  });

  it("measures at most once per frame for mutations elsewhere", () => {
    expect(effect).toMatch(/if \(measureFrame !== null\) return;\s*measureFrame = window\.requestAnimationFrame\(/);
    expect(transcript).toContain("if (measureFrame !== null) window.cancelAnimationFrame(measureFrame);");
  });

  it("keeps only a slow fallback tick for position-only layout changes", () => {
    expect(effect).toContain("window.setInterval(measure, 2000)");
    expect(effect).not.toContain("setInterval(measure, 400)");
  });
});
