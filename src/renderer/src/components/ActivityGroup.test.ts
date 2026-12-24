/**
 * The "Failures only" toggle in an expanded activity group: one labeled
 * toggle beside the failure count in the header, a sibling outside the
 * fold trigger. Unresolved failed rows stay in their original order
 * with their identity and read red; a superseded attempt stays visible
 * under All in neutral text with an explicit "Retried successfully"
 * status (details still inspectable), so the red rows match the
 * expanded badge; ActivityGroup's closed summary keeps the original
 * raw failed count. All brings the intervening notes back in theirs, a Market
 * tool's expected "no" is not a failure, short groups are unchanged,
 * retry-only groups offer no toggle, and a live update that leaves no
 * failures falls back to All. Synthetic data only; the toggle flips a
 * filter and never reruns a tool.
 */
import { describe, expect, it, vi } from "vitest";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ToolItem } from "../sessionProjection.js";
import type { TimelineStep } from "../timeline.js";
import {
  ActivityGroup,
  FailuresOnlyToggle,
  StepRow,
  failuresToggleVisible,
  retriedSuccessfullyTools,
  unresolvedFailedTools,
  visibleActivityEntries,
  type ActivityEntry,
} from "./ActivityGroup.js";
import { StepList, WorkFold, WorkGroup, visibleTimelineSteps } from "./TimelineWork.js";

function tool(
  id: string,
  toolName: string,
  outcome: "ok" | "failed" | "expected-no" = "ok",
  command = `run ${id}`,
): ToolItem {
  return {
    kind: "tool",
    id,
    requestId: `request-${id}`,
    toolName,
    input: { command },
    state: "done",
    settled: true,
    ...(outcome === "failed"
      ? { isError: true, output: "exit 1" }
      : outcome === "expected-no"
        ? {
            isError: true,
            output: JSON.stringify({
              ok: false,
              message: "The user declined this request. Nothing was spent.",
            }),
          }
        : { output: "done" }),
  } as ToolItem;
}

function note(id: string, text: string): ActivityEntry {
  return { kind: "note", id, text };
}

function entryIds(entries: readonly ActivityEntry[]): string[] {
  return entries.map((entry) =>
    entry.kind === "tool" ? entry.item.id : entry.id,
  );
}

/** Twelve entries, mixed outcomes, notes between the steps. */
function mixedGroup(): ActivityEntry[] {
  return [
    { kind: "tool", item: tool("t-101", "Bash", "failed") },
    note("n-201", "Retrying with verbose logging"),
    { kind: "tool", item: tool("t-102", "Read") },
    { kind: "tool", item: tool("t-103", "mcp__agenc-market__market_work", "expected-no") },
    note("n-202", "Logged the expected answer for comparison"),
    { kind: "tool", item: tool("t-104", "Bash", "failed") },
    { kind: "tool", item: tool("t-105", "Bash") },
    note("n-203", "Build artifacts cached"),
    { kind: "tool", item: tool("t-106", "Bash") },
    { kind: "tool", item: tool("t-107", "WebFetch") },
    note("n-204", "Snapshot matches the expected header"),
    { kind: "tool", item: tool("t-108", "Bash") },
  ];
}

describe("Failures only in a long activity group", () => {
  it("keeps failed rows in original order and identity, hiding notes and answered steps", () => {
    const entries = mixedGroup();
    const visible = visibleActivityEntries(entries, true);
    expect(entryIds(visible)).toEqual(["t-101", "t-104"]);
    // The very same rows, not copies: controls and identity ride along.
    expect(visible[0]).toBe(entries[0]);
    expect(visible[1]).toBe(entries[5]);
  });

  it("restoring All brings back intervening notes in their original order", () => {
    const entries = mixedGroup();
    expect(visibleActivityEntries(entries, false)).toBe(entries);
    expect(entryIds(visibleActivityEntries(entries, false))).toEqual([
      "t-101", "n-201", "t-102", "t-103", "n-202", "t-104",
      "t-105", "n-203", "t-106", "t-107", "n-204", "t-108",
    ]);
  });

  it("does not count a Market tool's expected no as a failure", () => {
    const entries: ActivityEntry[] = [
      { kind: "tool", item: tool("t-201", "market_work", "expected-no") },
      note("n-301", "Expected answer observed"),
      { kind: "tool", item: tool("t-202", "Bash") },
      { kind: "tool", item: tool("t-203", "Bash", "failed") },
      { kind: "tool", item: tool("t-204", "Bash") },
      note("n-302", "Exit code recorded"),
      { kind: "tool", item: tool("t-205", "market_post", "expected-no") },
    ];
    expect(entryIds(visibleActivityEntries(entries, true))).toEqual(["t-203"]);
  });

  it("recovers to All when a live update leaves no failed steps, then offers the toggle again", () => {
    const before: ActivityEntry[] = [
      { kind: "tool", item: tool("t-301", "Bash", "failed") },
      note("n-401", "One failing assertion"),
      { kind: "tool", item: tool("t-302", "Read") },
      { kind: "tool", item: tool("t-303", "Bash") },
      { kind: "tool", item: tool("t-304", "Bash") },
    ];
    expect(entryIds(visibleActivityEntries(before, true))).toEqual(["t-301"]);
    expect(failuresToggleVisible(4, 1)).toBe(true);

    // The failed step's result lands as a success: no failures remain,
    // so the toggle goes away and every row is back, notes in order.
    const recovered = before.map((entry) =>
      entry.kind === "tool" && entry.item.id === "t-301"
        ? { kind: "tool" as const, item: tool("t-301", "Bash") }
        : entry,
    );
    const recoveredFailed = recovered.filter(
      (entry) => entry.kind === "tool" && entry.item.isError === true,
    ).length;
    expect(recoveredFailed).toBe(0);
    expect(failuresToggleVisible(4, recoveredFailed)).toBe(false);
    expect(entryIds(visibleActivityEntries(recovered, false))).toEqual([
      "t-301", "n-401", "t-302", "t-303", "t-304",
    ]);

    // A later failure makes the toggle available again.
    expect(failuresToggleVisible(4, 1)).toBe(true);
  });

  it("filters two separate groups independently", () => {
    const one = mixedGroup();
    const two: ActivityEntry[] = [
      { kind: "tool", item: tool("t-501", "Read") },
      note("n-601", "Docs loaded"),
      { kind: "tool", item: tool("t-502", "Read") },
      { kind: "tool", item: tool("t-503", "Bash") },
      { kind: "tool", item: tool("t-504", "Bash") },
    ];
    expect(entryIds(visibleActivityEntries(one, true))).toEqual(["t-101", "t-104"]);
    // The other group has no failures: no toggle, and All is itself.
    expect(failuresToggleVisible(4, 0)).toBe(false);
    expect(visibleActivityEntries(two, false)).toBe(two);
    expect(entryIds(two)).toEqual(["t-501", "n-601", "t-502", "t-503", "t-504"]);
  });

  it("keeps short groups unchanged: two or fewer tools never offer the toggle", () => {
    expect(failuresToggleVisible(2, 1)).toBe(false);
    expect(failuresToggleVisible(1, 1)).toBe(false);
    expect(failuresToggleVisible(3, 1)).toBe(true);
    expect(failuresToggleVisible(12, 0)).toBe(false);

    const html = renderToStaticMarkup(
      createElement(ActivityGroup, {
        entries: [
          { kind: "tool", item: tool("t-601", "Bash", "failed") },
          note("n-701", "Smoke test failed on cold start"),
          { kind: "tool", item: tool("t-602", "Read") },
        ] as ActivityEntry[],
      }),
    );
    expect(html).not.toContain("Failures only");
    expect(html).not.toContain("ag-fold-head");
    expect(html).toContain("ag-step");
  });

  it("keeps a two-step failed-then-successful group at its baseline rendering", () => {
    // Short groups are unchanged, full stop: the superseded attempt
    // in a two-step group is NOT muted neutral and gains no
    // "Retried successfully" text — that treatment is long-group
    // only, where the badge/toggle/filter need it.
    const html = renderToStaticMarkup(
      createElement(ActivityGroup, {
        entries: [
          { kind: "tool", item: tool("t-611", "Bash", "failed", "npm test") },
          { kind: "tool", item: tool("t-612", "Bash", "ok", "npm test") },
        ] as ActivityEntry[],
      }),
    );
    expect(html).toContain("ag-step done err");
    expect(html).not.toContain("Retried successfully");
    expect(html).not.toContain("ag-step done retried");
    expect(html).not.toContain("Failures only");
  });

  it("closed summary keeps the original raw failed count", () => {
    // The buyer asked to keep the original collapsed summary: closed,
    // "N failed" counts every failedStep row, superseded attempts
    // included, exactly as the baseline did. The unresolved set
    // governs only the expanded group — its badge, toggle
    // eligibility, red rows, and the failures-only view (the mounted
    // ActivityGroup case below shows the badge switching on expand) —
    // while All preserves every failed row in place either way.
    const entries: ActivityEntry[] = [
      { kind: "tool", item: tool("t-621", "Bash", "failed", "npm test") },
      note("n-711", "Retrying the suite"),
      { kind: "tool", item: tool("t-622", "Bash", "ok", "npm test") },
      { kind: "tool", item: tool("t-623", "Bash", "failed", "npm run lint") },
      { kind: "tool", item: tool("t-624", "Read") },
    ];
    const html = renderToStaticMarkup(
      createElement(ActivityGroup, { entries, liveNote: "Running the last check" }),
    );
    expect(html).toContain("4 steps");
    expect(html).toContain("2 failed");
    expect(html).not.toContain("1 failed");
    expect(html).toContain("Running the last check");
    // All preserves both failed rows; failures-only is the one
    // unresolved row the expanded badge names.
    expect(entryIds(visibleActivityEntries(entries, false))).toEqual([
      "t-621", "n-711", "t-622", "t-623", "t-624",
    ]);
    expect(entryIds(visibleActivityEntries(entries, true))).toEqual(["t-623"]);
  });

  it("preserves the full group count and collapsed live status", () => {
    const html = renderToStaticMarkup(
      createElement(ActivityGroup, {
        entries: mixedGroup(),
        liveNote: "Running the last check",
      }),
    );
    // Collapsed: the original summary (all eight tools) and fail count,
    // the live status line, and no toggle until the group is expanded.
    expect(html).toContain("8 steps");
    expect(html).toContain("2 failed");
    expect(html).toContain("Running the last check");
    expect(html).not.toContain("Failures only");
    expect(html).toContain('aria-expanded="false"');
  });

  it("the toggle is one labeled native keyboard button with a persistent selected state", () => {
    // Pressing it (click and Enter, pressing again back to All, and
    // focus surviving a live update that removes the toggle) is covered
    // mounted below; no tool runner is in reach of this component, so
    // nothing can be rerun.
    const onChange = vi.fn();
    const selected = renderToStaticMarkup(
      createElement(FailuresOnlyToggle, { failuresOnly: true, onChange }),
    );
    // One native button: Tab reaches it, Enter and Space press it, and
    // aria-pressed carries the selected state while filtering.
    expect(selected.match(/<button type="button"/g)).toHaveLength(1);
    expect(selected).not.toContain("tabindex");
    expect(selected).toContain('class="ag-failures-toggle"');
    expect(selected).toContain('aria-pressed="true">Failures only</button>');
    const unselected = renderToStaticMarkup(
      createElement(FailuresOnlyToggle, { failuresOnly: false, onChange }),
    );
    expect(unselected).toContain('aria-pressed="false">Failures only</button>');
    expect(onChange).not.toHaveBeenCalled();
  });

  it("a superseded attempt renders neutral with its status; an unresolved row stays red", () => {
    const superseded = renderToStaticMarkup(
      createElement(StepRow, {
        item: tool("t-s1", "Bash", "failed", "npm test"),
        retriedSuccessfully: true,
      }),
    );
    expect(superseded).toContain("Retried successfully");
    expect(superseded).not.toContain("ag-step done err");
    expect(superseded).toContain("ag-step done retried");
    // Still inspectable: the row keeps its expand control.
    expect(superseded).toContain("ag-chevron");
    const unresolved = renderToStaticMarkup(
      createElement(StepRow, { item: tool("t-s2", "Bash", "failed", "npm run lint") }),
    );
    expect(unresolved).toContain("ag-step done err");
    expect(unresolved).not.toContain("Retried successfully");
  });
});

describe("Failures only in the timeline fold and live group", () => {
  it("keeps the first row red after a successful retry in a two-tool timeline", () => {
    const steps: TimelineStep[] = [
      { kind: "tool", id: "s-1", item: tool("t-1", "Bash", "failed", "npm test") },
      { kind: "tool", id: "s-2", item: tool("t-2", "Bash", "ok", "npm test") },
    ];
    const html = renderToStaticMarkup(createElement(StepList, { steps, cwd: "/repo" }));
    expect(html).toContain('class="ag-step done err"');
    expect(html).not.toContain("Retried successfully");
    expect(html).not.toContain("ag-step done retried");
  });

  function steps(): TimelineStep[] {
    return [
      { kind: "tool", id: "s-1", item: tool("t-701", "Bash", "failed") },
      { kind: "note", id: "s-2", text: "One failing assertion" },
      { kind: "tool", id: "s-3", item: tool("t-702", "Read") },
      { kind: "tool", id: "s-4", item: tool("t-703", "market_work", "expected-no") },
      { kind: "tool", id: "s-5", item: tool("t-704", "Bash", "failed") },
      { kind: "tool", id: "s-6", item: tool("t-705", "Bash") },
    ];
  }

  it("keeps failed steps in order and restores notes under All", () => {
    const all = steps();
    expect(visibleTimelineSteps(all, true).map((step) => step.id)).toEqual(["s-1", "s-5"]);
    expect(visibleTimelineSteps(all, false)).toBe(all);
    expect(visibleTimelineSteps(all, false).map((step) => step.id)).toEqual([
      "s-1", "s-2", "s-3", "s-4", "s-5", "s-6",
    ]);
  });

  it("collapsed fold and group keep their original summary and fail count", () => {
    const verbOf = () => "working";
    const formatDuration = (ms: number) => `${Math.round(ms / 1000)}s`;
    const foldHtml = renderToStaticMarkup(
      createElement(WorkFold, {
        fold: { kind: "fold", id: "fold-1", durationMs: 72_000, steps: steps() },
        formatDuration,
        verbOf,
      }),
    );
    expect(foldHtml).toContain("2 failed");
    expect(foldHtml).toContain('aria-expanded="false"');
    expect(foldHtml).not.toContain("Failures only");

    const groupHtml = renderToStaticMarkup(
      createElement(WorkGroup, {
        group: { kind: "group", id: "group-1", live: true, steps: steps() },
        formatDuration,
        verbOf,
      }),
    );
    expect(groupHtml).toContain("2 failed");
    expect(groupHtml).toContain('aria-expanded="false"');
    expect(groupHtml).not.toContain("Failures only");
  });
});

describe("unresolved failures: badge, toggle and filter read one set", () => {
  // A failed command later retried successfully is superseded: it stays
  // in All as history, offers no toggle by itself, and never shows
  // under failures-only. Mixed with a failure still standing, the badge
  // count and the failures-only rows are that one unresolved row.
  function retrySteps(): TimelineStep[] {
    return [
      { kind: "tool", id: "s-r1", item: tool("t-r1", "Bash", "failed", "npm test") },
      { kind: "note", id: "s-r2", text: "Retrying the suite" },
      { kind: "tool", id: "s-r3", item: tool("t-r2", "Bash", "ok", "npm test") },
      { kind: "tool", id: "s-r4", item: tool("t-r3", "Read") },
      { kind: "tool", id: "s-r5", item: tool("t-r4", "Bash", "ok", "npm run build") },
    ];
  }
  function mixedSteps(): TimelineStep[] {
    return [
      ...retrySteps(),
      { kind: "tool", id: "s-r6", item: tool("t-r5", "Bash", "failed", "npm run lint") },
    ];
  }

  it("retry-only: no unresolved failures, no toggle, superseded row stays in All", () => {
    const steps = retrySteps();
    const tools = steps.flatMap((step) => (step.kind === "tool" ? [step.item] : []));
    expect(unresolvedFailedTools(tools).size).toBe(0);
    // The superseded attempt is the retried set: neutral, status said
    // outright, never counted and never offered a toggle.
    expect([...retriedSuccessfullyTools(tools)].map((item) => item.id)).toEqual(["t-r1"]);
    expect(failuresToggleVisible(tools.length, unresolvedFailedTools(tools).size)).toBe(false);
    expect(visibleTimelineSteps(steps, true)).toEqual([]);
    expect(visibleTimelineSteps(steps, false).map((step) => step.id)).toEqual([
      "s-r1", "s-r2", "s-r3", "s-r4", "s-r5",
    ]);
    const entries: ActivityEntry[] = steps.flatMap((step): ActivityEntry[] =>
      step.kind === "tool"
        ? [{ kind: "tool" as const, item: step.item }]
        : step.kind === "note"
          ? [{ kind: "note" as const, id: step.id, text: step.text }]
          : [],
    );
    expect(visibleActivityEntries(entries, true)).toEqual([]);
    expect(entryIds(visibleActivityEntries(entries, false))).toContain("t-r1");
  });

  it("mixed retry and unresolved: badge count equals the failures-only rows", () => {
    const steps = mixedSteps();
    const tools = steps.flatMap((step) => (step.kind === "tool" ? [step.item] : []));
    const unresolved = unresolvedFailedTools(tools);
    expect([...unresolved].map((item) => item.id)).toEqual(["t-r5"]);
    // Exactly one red row beside the "1 failed" badge: the superseded
    // npm test attempt is the retried set, disjoint from unresolved.
    expect([...retriedSuccessfullyTools(tools)].map((item) => item.id)).toEqual(["t-r1"]);
    expect(visibleTimelineSteps(steps, true).map((step) => step.id)).toEqual(["s-r6"]);
    expect(visibleTimelineSteps(steps, true)).toHaveLength(unresolved.size);
    // All still carries the superseded attempt and the note, in order.
    expect(visibleTimelineSteps(steps, false).map((step) => step.id)).toEqual([
      "s-r1", "s-r2", "s-r3", "s-r4", "s-r5", "s-r6",
    ]);
  });

  it("a chained passing command supersedes its final command's failure", () => {
    const tools = [
      tool("t-c1", "Bash", "failed", "npm test"),
      tool("t-c2", "Bash", "ok", "npm run build && npm test"),
      tool("t-c3", "Read"),
      tool("t-c4", "Bash", "ok", "ls"),
    ];
    expect(unresolvedFailedTools(tools).size).toBe(0);
  });
});

/**
 * Mounted evidence (headless Electron, real WorkFold/WorkGroup): a
 * retry-only fold offers no toggle and no badge while its superseded
 * row stays in All, neutral with "Retried successfully" and its details
 * still inspectable; a mixed fold shows exactly one red row beside its
 * "1 failed" badge, one labeled toggle beside the count in the header
 * as a sibling outside the fold trigger, and failures-only rows that
 * agree with the badge; an ActivityGroup's closed badge keeps the
 * original raw count and switches to the unresolved count expanded;
 * Enter on the focused toggle filters the live
 * group; and a live update that resolves the last failure removes the
 * toggle, restores All, and hands focus to the group head instead of
 * the page body.
 */
it.skipIf(process.platform !== "linux")(
  "mounted WorkFold/WorkGroup: retry-only, mixed, keyboard and live-focus",
  async () => {
    const { spawn } = await import("node:child_process");
    const { createRequire } = await import("node:module");
    const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join, resolve } = await import("node:path");
    const { build } = await import("esbuild");
    const repo = resolve(import.meta.dirname, "../../../..");
    const directory = await mkdtemp(join(tmpdir(), "agenc-failures-only-"));
    try {
      await build({
        stdin: {
          contents: String.raw`
            import React from 'react';
            import { createRoot } from 'react-dom/client';
            import { flushSync } from 'react-dom';
            import { WorkFold, WorkGroup } from './src/renderer/src/components/TimelineWork.tsx';
            import { ActivityGroup } from './src/renderer/src/components/ActivityGroup.tsx';
            import './src/renderer/styles.css';
            const tool = (id, outcome, command) => ({
              kind: 'tool', id, requestId: 'request-' + id, toolName: 'Bash',
              input: { command }, state: 'done', settled: true,
              ...(outcome === 'failed' ? { isError: true, output: 'exit 1' } : { output: 'done' }),
            });
            const step = (item) => ({ kind: 'tool', id: 's-' + item.id, item });
            const retry = () => [
              step(tool('t-r1', 'failed', 'npm test')),
              { kind: 'note', id: 's-note', text: 'Retrying the suite' },
              step(tool('t-r2', 'ok', 'npm test')),
              step(tool('t-r3', 'ok', 'npm run build')),
              step(tool('t-r4', 'ok', 'ls src')),
            ];
            const short = () => [step(tool('t-1', 'failed', 'npm test')), step(tool('t-2', 'ok', 'npm test'))];
            const mixed = () => [...retry(), step(tool('t-r5', 'failed', 'npm run lint'))];
            const resolved = () => [...mixed(), step(tool('t-r6', 'ok', 'npm run lint'))];
            const activityMixed = () => mixed().map((entry) => entry.kind === 'tool'
              ? { kind: 'tool', item: entry.item }
              : { kind: 'note', id: entry.id, text: entry.text });
            const verbOf = () => 'working';
            const formatDuration = (ms) => Math.round(ms / 1000) + 's';
            let groupSteps = mixed();
            const root = createRoot(document.getElementById('root'));
            function render() {
              flushSync(() => root.render(<>
                <div data-case="fold-short"><WorkFold fold={{ kind: 'fold', id: 'fold-short', durationMs: 60000, steps: short() }} formatDuration={formatDuration} verbOf={verbOf} /></div>
                <div data-case="group-short"><WorkGroup group={{ kind: 'group', id: 'group-short', live: true, steps: short() }} formatDuration={formatDuration} verbOf={verbOf} /></div>
                <div data-case="fold-retry"><WorkFold fold={{ kind: 'fold', id: 'fold-retry', durationMs: 60000, steps: retry() }} formatDuration={formatDuration} verbOf={verbOf} /></div>
                <div data-case="fold-mixed"><WorkFold fold={{ kind: 'fold', id: 'fold-mixed', durationMs: 60000, steps: mixed() }} formatDuration={formatDuration} verbOf={verbOf} /></div>
                <div data-case="group-live"><WorkGroup group={{ kind: 'group', id: 'group-live', live: true, steps: groupSteps }} formatDuration={formatDuration} verbOf={verbOf} /></div>
                <div data-case="activity-mixed"><ActivityGroup entries={activityMixed()} /></div>
              </>));
            }
            function snapshot() {
              const cases = {};
              for (const node of document.querySelectorAll('[data-case]')) {
                const badge = node.querySelector('.tl-work-head-fails, .ag-fold-fails');
                const toggleEl = node.querySelector('.ag-failures-toggle');
                cases[node.dataset.case] = {
                  badge: badge?.textContent ?? null,
                  toggle: [...node.querySelectorAll('.ag-failures-toggle')].map((b) => ({
                    text: b.textContent, pressed: b.getAttribute('aria-pressed'),
                  })),
                  // Beside the count in the expanded header, a sibling
                  // outside the fold trigger: same header row, badge
                  // before it, never nested in the trigger button.
                  toggleInHeader: toggleEl !== null && toggleEl.parentElement?.classList.contains('tl-work-header') === true,
                  toggleOutsideTrigger: toggleEl !== null && toggleEl.closest('.tl-work-head') === null,
                  badgeBeforeToggle: badge !== null && toggleEl !== null &&
                    (badge.compareDocumentPosition(toggleEl) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
                  labels: [...node.querySelectorAll('.ag-step-label')].map((n) => n.textContent),
                  rows: [...node.querySelectorAll('.ag-step')].map((row) => ({
                    label: row.querySelector('.ag-step-label')?.textContent ?? null,
                    status: row.querySelector('.ag-step-status')?.textContent ?? null,
                    err: row.classList.contains('err'),
                    color: getComputedStyle(row.querySelector('.ag-step-head')).color,
                    detail: row.querySelector('.ag-step-detail')?.textContent ?? null,
                  })),
                  notes: [...node.querySelectorAll('.tl-note, .ag-note')].map((n) => n.textContent),
                };
              }
              const active = document.activeElement;
              return { cases, active: {
                tag: active?.tagName ?? null,
                cls: active?.className ?? null,
                text: active?.textContent ?? null,
                pressed: active?.getAttribute?.('aria-pressed') ?? null,
                case: active?.closest?.('[data-case]')?.dataset.case ?? null,
              } };
            }
            window.fixture = {
              snapshot,
              resolveGroup() { groupSteps = resolved(); render(); },
            };
            render();
          `,
          resolveDir: repo,
          sourcefile: "failures-only.jsx",
          loader: "jsx",
        },
        bundle: true,
        platform: "browser",
        format: "iife",
        outfile: join(directory, "renderer.js"),
        logLevel: "silent",
        loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      });
      await writeFile(
        join(directory, "index.html"),
        '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>',
      );
      await writeFile(join(directory, "main.cjs"), String.raw`
        const { app, BrowserWindow } = require('electron');
        app.setPath('userData', process.env.FAILURES_PROFILE);
        const tick = () => new Promise((done) => setTimeout(done, 60));
        app.whenReady().then(async () => {
          let win;
          try {
            win = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, nodeIntegration: false, contextIsolation: true } });
            await win.loadFile(process.env.FAILURES_HTML);
            const run = async (code) => { const value = await win.webContents.executeJavaScript(code); await tick(); return win.webContents.executeJavaScript('window.fixture.snapshot()'); };
            const expanded = await run('document.querySelectorAll(".tl-work-head").forEach((b) => b.click()); window.fixture.snapshot()');
            const activityExpanded = await run('document.querySelector("[data-case=activity-mixed] .ag-fold-head").click(); window.fixture.snapshot()');
            const inspected = await run('document.querySelector("[data-case=fold-retry] .ag-step.retried .ag-step-head").click(); window.fixture.snapshot()');
            const mixedFiltered = await run('document.querySelector("[data-case=fold-mixed] .ag-failures-toggle").click(); window.fixture.snapshot()');
            const focused = await run('document.querySelector("[data-case=fold-mixed] .ag-failures-toggle").click(); document.querySelector("[data-case=group-live] .ag-failures-toggle").focus(); window.fixture.snapshot()');
            win.webContents.focus();
            win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
            win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
            win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
            await tick();
            const entered = await run('window.fixture.snapshot()');
            const liveResolved = await run('window.fixture.resolveGroup(); window.fixture.snapshot()');
            const result = { expanded, activityExpanded, inspected, mixedFiltered, focused, entered, liveResolved };
            await new Promise((done) => process.stdout.write('FAILURES_RESULT:' + JSON.stringify(result) + '\n', done));
          } catch (error) {
            process.stderr.write(String(error.stack || error) + '\n');
            app.exit(1);
            return;
          } finally {
            if (win && !win.isDestroyed()) win.destroy();
          }
          app.quit();
        });
      `);
      const electron = createRequire(import.meta.url)("electron") as string;
      const output = await new Promise<string>((resolveOutput, reject) => {
        const child = spawn(
          electron,
          ["--headless", "--no-sandbox", "--disable-gpu", join(directory, "main.cjs")],
          {
            cwd: repo,
            env: {
              ...process.env,
              ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
              FAILURES_PROFILE: join(directory, "profile"),
              FAILURES_HTML: join(directory, "index.html"),
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let stdout = "", stderr = "";
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Failures-only fixture timed out: " + stderr));
        }, 25_000);
        child.stdout.on("data", (data) => { stdout += String(data); });
        child.stderr.on("data", (data) => { stderr += String(data); });
        child.on("error", (error) => { clearTimeout(timer); reject(error); });
        child.on("close", (code) => {
          clearTimeout(timer);
          code === 0 ? resolveOutput(stdout) : reject(new Error(stderr));
        });
      });
      const result = JSON.parse(output.split("FAILURES_RESULT:")[1]!.trim());

      for (const name of ["fold-short", "group-short"]) {
        const short = result.expanded.cases[name];
        expect(short.rows[0]).toMatchObject({ err: true, status: null });
        expect(short.toggle).toEqual([]);
      }

      // Retry-only fold, expanded: no badge, no toggle, and the
      // superseded failed row is still there under All, note in place —
      // neutral text with its status, no red row anywhere.
      const retryCase = result.expanded.cases["fold-retry"];
      expect(retryCase.badge).toBeNull();
      expect(retryCase.toggle).toEqual([]);
      expect(retryCase.labels).toEqual([
        "Ran npm test", "Ran npm test", "Ran npm run build", "Ran ls src",
      ]);
      expect(retryCase.notes).toEqual(["Retrying the suite"]);
      expect(retryCase.rows[0]).toMatchObject({
        label: "Ran npm test", status: "Retried successfully", err: false,
      });
      expect(retryCase.rows.every((row: { err: boolean }) => !row.err)).toBe(true);
      // Neutral means the same computed color as an ordinary row.
      expect(retryCase.rows[0].color).toBe(retryCase.rows[1].color);
      // Its attempt details are still inspectable in place.
      const inspectedRow = result.inspected.cases["fold-retry"].rows[0];
      expect(inspectedRow.detail).toContain("npm test");
      expect(inspectedRow.detail).toContain("exit 1");

      // Mixed fold under All: badge says 1 failed and exactly one row
      // reads red — the unresolved lint run. The superseded npm test
      // attempt is neutral with its status, not a second red row.
      const mixedAll = result.expanded.cases["fold-mixed"];
      expect(mixedAll.badge).toBe("1 failed");
      expect(mixedAll.rows.filter((row: { err: boolean }) => row.err)).toHaveLength(1);
      expect(mixedAll.rows.find((row: { err: boolean }) => row.err).label).toBe("Ran npm run lint");
      expect(mixedAll.rows[0]).toMatchObject({
        label: "Ran npm test", status: "Retried successfully", err: false,
      });
      expect(mixedAll.rows[0].color).not.toBe(
        mixedAll.rows.find((row: { err: boolean }) => row.err).color,
      );
      // One labeled toggle, beside the count in the expanded header,
      // a sibling outside the fold trigger.
      expect(mixedAll.toggle).toEqual([{ text: "Failures only", pressed: "false" }]);
      expect(mixedAll.toggleInHeader).toBe(true);
      expect(mixedAll.toggleOutsideTrigger).toBe(true);
      expect(mixedAll.badgeBeforeToggle).toBe(true);

      // ActivityGroup keeps the original collapsed summary: closed,
      // its badge counts every failed row (the superseded npm test
      // attempt plus the unresolved lint run); expanded, the badge
      // counts the unresolved set beside exactly one red row, the
      // superseded attempt neutral, toggle beside the count.
      const activityClosed = result.expanded.cases["activity-mixed"];
      expect(activityClosed.badge).toBe("2 failed");
      expect(activityClosed.toggle).toEqual([]);
      expect(activityClosed.labels).toEqual([]);
      const activityOpen = result.activityExpanded.cases["activity-mixed"];
      expect(activityOpen.badge).toBe("1 failed");
      expect(activityOpen.rows.filter((row: { err: boolean }) => row.err)).toHaveLength(1);
      expect(activityOpen.rows.find((row: { err: boolean }) => row.err).label).toBe("Ran npm run lint");
      expect(activityOpen.rows[0]).toMatchObject({
        label: "Ran npm test", status: "Retried successfully", err: false,
      });
      expect(activityOpen.notes).toEqual(["Retrying the suite"]);
      expect(activityOpen.toggle).toEqual([{ text: "Failures only", pressed: "false" }]);
      expect(activityOpen.badgeBeforeToggle).toBe(true);

      // Failures-only shows that one unresolved row — not the
      // superseded attempt beside it — and the toggle's selected
      // state persists while filtering.
      const mixedCase = result.mixedFiltered.cases["fold-mixed"];
      expect(mixedCase.badge).toBe("1 failed");
      expect(mixedCase.labels).toEqual(["Ran npm run lint"]);
      expect(mixedCase.notes).toEqual([]);
      expect(mixedCase.toggle).toEqual([{ text: "Failures only", pressed: "true" }]);
      // Pressing it again (the focused step's first click) returns to All.
      expect(result.focused.cases["fold-mixed"].toggle).toEqual([
        { text: "Failures only", pressed: "false" },
      ]);
      expect(result.focused.cases["fold-mixed"].labels).toContain("Ran npm run build");

      // Keyboard: focus lands on the live group's toggle and Enter
      // alone filters it to the unresolved row.
      expect(result.focused.active).toMatchObject({
        text: "Failures only", pressed: "false", case: "group-live",
      });
      const enteredCase = result.entered.cases["group-live"];
      expect(enteredCase.labels).toEqual(["Ran npm run lint"]);
      expect(enteredCase.toggle).toEqual([{ text: "Failures only", pressed: "true" }]);
      expect(result.entered.active).toMatchObject({ text: "Failures only", pressed: "true" });

      // Live update resolves the last failure while that button holds
      // focus: toggle and badge go, All returns in original order, and
      // focus is handed to the group head, not dropped on the body.
      const liveCase = result.liveResolved.cases["group-live"];
      expect(liveCase.badge).toBeNull();
      expect(liveCase.toggle).toEqual([]);
      expect(liveCase.labels).toEqual([
        "Ran npm test", "Ran npm test", "Ran npm run build", "Ran ls src",
        "Ran npm run lint", "Ran npm run lint",
      ]);
      expect(liveCase.notes).toEqual(["Retrying the suite"]);
      expect(result.liveResolved.active.case).toBe("group-live");
      expect(result.liveResolved.active.cls).toContain("tl-work-head");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
  40_000,
);
