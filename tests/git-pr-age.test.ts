import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const now = new Date(2026, 0, 15, 12).getTime();
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([
  ["a future update", -1, "just now"],
  ["an invalid date", null, ""],
  ["1 ms before 2m", 2 * minute - 1, "just now"],
  ["2m", 2 * minute, "2m ago"],
  ["59m31s", 59 * minute + 31_000, "59m ago"],
  ["1 ms before 1h", hour - 1, "59m ago"],
  ["1h", hour, "1h ago"],
  ["23h31m", 23 * hour + 31 * minute, "23h ago"],
  ["1 ms before 24h", day - 1, "23h ago"],
  ["24h", day, "yesterday"],
  ["1 ms before 48h", 2 * day - 1, "yesterday"],
  ["48h", 2 * day, "2d ago"],
  ["1 ms before 30d", 30 * day - 1, "29d ago"],
  ["30d across New Year", 30 * day, "Dec 16"],
] as const)("shows the PR age for %s", async (_, elapsed, expected) => {
  const dom = installMiniDom();
  const action = vi.fn();
  vi.stubGlobal("fetch", action);
  dom.window.agenc = { timeline: true, gitPrs: action, gitAutoMerge: action, browserShow: action, browserNewTab: action };
  dom.window.localStorage = { setItem: action };
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { PullRequestRows } = await import("../src/renderer/src/components/GitRail.js");
  // Run the hover delay without advancing the age by even a millisecond.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(Date, "now").mockReturnValue(now);
  const pr = {
    number: 7, title: "Example change", repo: "example/project", branch: "topic", state: "open" as const,
    additions: 1, deletions: 0, files: 1, author: "example", url: "https://example.test/pull/7", ci: null,
    updatedAt: elapsed === null ? "invalid" : new Date(now - elapsed).toISOString(),
  };
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  try {
    await act(async () => {
      root.render(createElement(PullRequestRows, { cwd: "/project", prs: [pr], ciFor: null, onToggleCi: action, onDismiss: action }));
    });
    const open = container.querySelector(".git-row-open")!;
    expect(open.getAttribute("aria-label")).toBe("Open pull request #7, Example change");
    expect(container.querySelector(".gitp-count")?.textContent).toBe(String(container.querySelectorAll(".git-row").length));
    await act(async () => {
      open.dispatchEvent(new MiniEvent("mouseover"));
      vi.runOnlyPendingTimers();
    });
    expect(container.querySelector(".git-hover-age")?.textContent).toBe(expected);
    expect(action).not.toHaveBeenCalled();
  } finally {
    await act(async () => { root.unmount(); });
  }
});
