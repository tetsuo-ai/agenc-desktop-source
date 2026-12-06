/**
 * The Goal rows follow the app's own patterns. The stage name and its
 * detail share one line, as a "+" sheet row's label and hint do; the
 * dot is the sidebar's running dot; the surfaces are the shared tokens; and
 * "Apply to my files" is the permission card's button.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const styles = read("../src/renderer/styles.css");
const permission = read("../src/renderer/src/components/permission-request.css");
const stageLine = read("../src/renderer/src/components/GoalStageLine.tsx");
const app = read("../src/renderer/src/App.tsx");
const sessionView = read("../src/renderer/src/components/SessionView.tsx");
const transcript = read("../src/renderer/src/components/Transcript.tsx");
const apply = read("../src/renderer/src/components/GoalApply.tsx");

/** The body of a standalone rule: the selector opens the block itself. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`(?<!,)\\n${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("the Goal stage row", () => {
  it("keeps the stage, detail, cost and controls on one line", () => {
    const line = rule(styles, ".goal-stage-line");
    expect(line).toContain("align-items: center");
    expect(line).toContain("white-space: nowrap");
    const text = rule(styles, ".goal-stage-text");
    expect(text).toContain("align-items: baseline");
    expect(text).toContain("flex-wrap: nowrap");
    expect(text).toContain("overflow: hidden");
    expect(rule(styles, ".goal-stage-actions")).toContain("flex-wrap: nowrap");
  });

  it("keeps the name and truncates the detail while exposing the full title", () => {
    expect(stageLine).toMatch(
      /<span className="goal-stage-text" title=\{title\}>\s*<span className="goal-stage-name">\{label\}<\/span>\s*\{description\.length > 0 && \(\s*<span className="goal-stage-desc">/,
    );
    expect(rule(styles, ".goal-stage-name")).toContain("flex: none");
    expect(rule(styles, ".goal-stage-desc")).toContain("text-overflow: ellipsis");
    expect(stageLine).not.toContain("Follow-ups go to chat.");
    expect(stageLine).toContain("Resume keeps its limits.");
    expect(stageLine).toContain("Retained work: ${recovery.worktreePath}");
    expect(stageLine).toContain("Evidence: ${recovery.evidencePath}");
  });

  it("reserves the measured sheet overlap for the last chat line", () => {
    expect(transcript).toContain('target.style.setProperty("--sheet-overlap"');
    const scroll = rule(styles, ".transcript");
    expect(styles).toContain("max(var(--ask-sheet-h, 0px), var(--sheet-overlap, 0px))");
    expect(scroll).toContain("overflow-y: auto");
  });

  it("lets the composer use its normal placeholder during Goals", () => {
    expect(app).not.toContain("composerMessageHint");
    expect(sessionView).not.toContain("composerMessageHint");
    expect(app).not.toContain("Ask in chat. This Goal");
  });

  it("centres the sidebar's running dot on the first line's lowercase letters", () => {
    const mark = rule(styles, ".goal-stage-mark");
    expect(mark).toContain("vertical-align: middle");
    expect(mark).toContain("background: var(--brand)");
    expect(mark).toContain("border-radius: var(--radius-round)");
    expect(mark).toContain("animation: dot-pulse");
  });

  it("wears the attached sheet's surface and no literal colour", () => {
    const line = rule(styles, ".goal-stage-line");
    expect(line).toContain("background: var(--menu-surface)");
    expect(line).toContain("box-shadow: var(--ui-shadow)");
    const goalRules = [...styles.matchAll(/\n([^\n{}]*\.goal-(?:stage|apply)[^{]*)\{([^}]*)\}/g)];
    expect(goalRules.length).toBeGreaterThan(5);
    for (const [, selector, body] of goalRules) {
      expect(body, selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});

describe("the Goal Apply row", () => {
  it("uses the permission card's button", () => {
    expect(permission).toMatch(
      /\.permission-request :is\(\.permission-decision, \.permission-request-details\),\n\.goal-apply \.goal-apply-btn \{/,
    );
    expect(apply).toContain('import "./permission-request.css";');
  });

  it("keeps the button's height once the change is applied", () => {
    expect(rule(styles, ".goal-apply")).toContain("min-height: 32px");
  });
});
