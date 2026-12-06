/**
 * With the chat look a chat has no git strip (product decision, 2026-11-18): no branch bar with its uncommitted
 * count over the composer, no pull request rows in the chat. The branch, what is uncommitted and the
 * pull requests are in the header's workspace and git panel (GitPanel, PullRequestRows).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { PullRequestRows } from "../src/renderer/src/components/GitRail.js";

afterEach(() => vi.unstubAllGlobals());

function stubWindow(): void {
  const store = { getItem: () => null, setItem() {}, removeItem() {} };
  vi.stubGlobal("window", {
    agenc: { timeline: true, platform: "darwin", onEvent: () => () => {} },
    location: { search: "", href: "http://localhost/" },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    localStorage: store, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout,
  });
  vi.stubGlobal("localStorage", store);
}

it("draws no git strip in a chat with the look", async () => {
  stubWindow();
  const { SessionView } = await import("../src/renderer/src/components/SessionView.js");
  const noop = () => {};
  const html = renderToStaticMarkup(createElement(SessionView as never, {
    session: { sessionId: "s", cwd: "/w/project" }, items: [], running: false, model: null, daemonOffline: false, queued: [],
    onQueueSteer: noop, onQueueEdit: noop, onQueueRemove: noop, onQueueSideChat: noop, onQueueDisable: noop, onQueueReorder: noop,
    onSend: () => true, onRetry: () => true, onStop: noop,
  } as never));
  expect(html.length).toBeGreaterThan(0);
  expect(html).not.toContain("chat-branch-slot");
  expect(html).not.toContain("git-rail");
});

it("lists the pull requests in the git panel with the rail's rows", () => {
  const pr = (number: number, state: "open" | "merged", ci: { passed: number; failed: number; pending: number } | null) => ({
    number, title: `Change ${number}`, repo: "tetsuo-ai/agenc-desktop-source", branch: `branch-${number}`, state, additions: 12, deletions: 3,
    files: 2, author: "someone", updatedAt: "2026-11-18T10:00:00Z", url: `https://github.com/tetsuo-ai/agenc-desktop-source/pull/${number}`, ci,
  });
  const html = renderToStaticMarkup(createElement(PullRequestRows, {
    cwd: "/w/project", prs: [pr(512, "merged", null), pr(518, "open", { passed: 3, failed: 1, pending: 0 })],
    ciFor: null, onToggleCi: () => {}, onDismiss: () => {},
  }));
  expect(html).toContain('aria-label="Pull requests"');
  expect(html).toMatch(/Pull requests<\/span><span class="gitp-count">2</);
  // Open ones first, each with its CI chip or its end state.
  expect(html.indexOf("#518")).toBeLessThan(html.indexOf("#512"));
  expect(html).toContain("git-ci-chip");
  expect(html).toContain(">Merged<");
  expect(renderToStaticMarkup(createElement(PullRequestRows, { cwd: "/w", prs: [], ciFor: null, onToggleCi: () => {}, onDismiss: () => {} }))).toBe("");
});
