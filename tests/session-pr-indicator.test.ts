/**
 * The session row's pull request mark: which PR a session stands for, and
 * what its state says.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  sessionPr,
  sessionPrIndicator,
  sessionPrLabel,
  type SessionPrRow,
} from "../src/renderer/src/sessionPr.js";

const pr = (over: Partial<SessionPrRow> = {}): SessionPrRow => ({
  number: 1,
  title: "a change",
  repo: "owner/repo",
  branch: "feat/thing",
  state: "open",
  updatedAt: "2026-09-09T10:00:00Z",
  url: "https://github.com/owner/repo/pull/1",
  ci: null,
  mergeable: "clean",
  ...over,
});

describe("which PR a session stands for", () => {
  it("matches the session's own branch, not the repository's other work", () => {
    const found = sessionPr(
      [pr({ number: 7, branch: "other" }), pr({ number: 8, branch: "mine" })],
      "mine",
    );
    expect(found?.number).toBe(8);
  });

  it("takes the most recently updated when a branch carries several", () => {
    // A branch outlives one PR: merged, reopened, superseded. The one the
    // session is living in is the one that moved last.
    const found = sessionPr(
      [
        pr({ number: 3, updatedAt: "2026-09-01T00:00:00Z", state: "closed" }),
        pr({ number: 9, updatedAt: "2026-09-08T00:00:00Z" }),
        pr({ number: 5, updatedAt: "2026-09-04T00:00:00Z" }),
      ],
      "feat/thing",
    );
    expect(found?.number).toBe(9);
  });

  it("breaks a tie on the higher number, so the newer PR wins", () => {
    const found = sessionPr([pr({ number: 4 }), pr({ number: 11 })], "feat/thing");
    expect(found?.number).toBe(11);
  });

  it("has nothing to show without a branch or without a match", () => {
    expect(sessionPr([pr()], undefined)).toBeNull();
    expect(sessionPr([pr()], "")).toBeNull();
    expect(sessionPr([pr({ branch: "elsewhere" })], "feat/thing")).toBeNull();
    expect(sessionPr([], "feat/thing")).toBeNull();
  });
});

describe("what the mark says", () => {
  it("shows merged, because the branch and worktree are still there", () => {
    expect(sessionPrIndicator(pr({ state: "merged" }))).toBe("merged");
  });

  it("shows conflicts ahead of a passing or running CI", () => {
    expect(
      sessionPrIndicator(
        pr({ mergeable: "conflicting", ci: { passed: 3, failed: 0, pending: 1 } }),
      ),
    ).toBe("conflicting");
  });

  it("shows failing checks", () => {
    expect(
      sessionPrIndicator(pr({ ci: { passed: 2, failed: 1, pending: 0 } })),
    ).toBe("failing");
  });

  it("shows checks still running", () => {
    expect(
      sessionPrIndicator(pr({ ci: { passed: 1, failed: 0, pending: 2 } })),
    ).toBe("checking");
  });

  it("does not read a merge or CI verdict off a finished PR", () => {
    // GitHub keeps reporting mergeable on a closed PR; nothing is being asked
    // of the user there, so the terminal state wins.
    expect(sessionPrIndicator(pr({ state: "merged", mergeable: "conflicting" }))).toBe(
      "merged",
    );
    expect(
      sessionPrIndicator(
        pr({ state: "closed", ci: { passed: 0, failed: 4, pending: 0 } }),
      ),
    ).toBe("closed");
  });

  it("treats an unknown merge verdict as no news", () => {
    // "unknown" is GitHub still recomputing, not a conflict.
    expect(sessionPrIndicator(pr({ mergeable: "unknown" }))).toBe("open");
  });

  it("keeps a draft distinct from an open PR", () => {
    expect(sessionPrIndicator(pr({ state: "draft" }))).toBe("draft");
  });
});

describe("the hover line", () => {
  it("names the PR and what it wants", () => {
    const conflicted = pr({ number: 226, mergeable: "conflicting" });
    expect(sessionPrLabel(conflicted, sessionPrIndicator(conflicted))).toBe(
      "owner/repo#226 has conflicts",
    );
    const merged = pr({ number: 225, state: "merged" });
    expect(sessionPrLabel(merged, sessionPrIndicator(merged))).toBe(
      "owner/repo#225 merged",
    );
  });
});

describe("the mark in the sidebar", () => {
  const sidebar = readFileSync(
    new URL("../src/renderer/src/components/Sidebar.tsx", import.meta.url),
    "utf8",
  );
  // Comments are stripped first: a comment sitting between two rules is
  // otherwise captured as part of the following selector.
  const styles = readFileSync(
    new URL("../src/renderer/styles.css", import.meta.url),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  /** Last declaration wins, the way the cascade resolves it. */
  function declarations(selector: string): string {
    const found: string[] = [];
    const rule = /([^{}]+)\{([^}]*)\}/g;
    let match: RegExpExecArray | null;
    while ((match = rule.exec(styles)) !== null) {
      const selectors = (match[1] ?? "").split(",").map((one) => one.trim());
      if (selectors.includes(selector)) found.push(match[2] ?? "");
    }
    expect(found.length, `missing ${selector} rule`).toBeGreaterThan(0);
    return found[found.length - 1] ?? "";
  }

  it("replaces the glyph rather than sitting beside it", () => {
    // Both branches of the same conditional: a row shows one or the other.
    expect(sidebar).toContain('className={`session-pr state-${prIndicator}`}');
    expect(sidebar).toContain('<span className="session-glyph" aria-hidden="true" />');
  });

  it("yields the slot to a live turn", () => {
    // statusLabel (running, waiting, finished-unseen) is tested first, so a
    // session that is doing something still shows what it is doing.
    const order = sidebar.indexOf("statusLabel !== null ?");
    const mark = sidebar.indexOf("prIndicator !== null ?");
    expect(order).toBeGreaterThan(-1);
    expect(mark).toBeGreaterThan(order);
  });

  it("keeps the glyph's 6px slot so titles stay aligned", () => {
    const mark = declarations(".app-sidebar .session-pr");
    expect(mark).toContain("width: 6px");
    expect(mark).toContain("margin-inline: 1px");
    // The icon is drawn larger than the slot and overflows it on purpose.
    const icon = declarations(".app-sidebar .session-pr .ui-icon-svg");
    expect(icon).toContain("width: 12px");
    expect(icon).toContain("overflow: visible");
  });

  it("centres the icon on the slot, not at its top edge", () => {
    // An overflowing grid item is not reliably centred by `place-items`: it
    // sat at the slot's top, which put the icon 3px below the title's centre
    // line. Measured in the running app after this rule: 0.01px apart.
    expect(declarations(".app-sidebar .session-pr")).toContain(
      "position: relative",
    );
    const icon = declarations(".app-sidebar .session-pr .ui-icon-svg");
    expect(icon).toContain("position: absolute");
    expect(icon).toContain("top: 50%");
    expect(icon).toContain("left: 50%");
    expect(icon).toContain("translate(-50%, -50%)");
  });

  it("gives merged its own colour, distinct from open", () => {
    expect(declarations(".app-sidebar .session-pr.state-merged")).toContain(
      "var(--ok)",
    );
    expect(declarations(".app-sidebar .session-pr.state-open")).toContain(
      "var(--brand)",
    );
  });

  it("paints the two states that ask for work in the error ink", () => {
    expect(
      declarations(".app-sidebar .session-pr.state-conflicting"),
    ).toContain("var(--err)");
    expect(declarations(".app-sidebar .session-pr.state-failing")).toContain(
      "var(--err)",
    );
  });

  it("asks about PRs for every session folder, with no remote renderer left to skip", () => {
    expect(sidebar).toContain('sessions.map((session) => session.cwd ?? "").filter((cwd) => cwd.length > 0)');
    expect(sidebar).not.toContain("remote ? [] :");
  });
});
