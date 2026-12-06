import { describe, expect, it } from "vitest";

import {
  SESSION_NAVIGATION_HISTORY_LIMIT,
  canGoBackSessionNavigation,
  canGoForwardSessionNavigation,
  createSessionNavigationHistory,
  goBackSessionNavigation,
  goForwardSessionNavigation,
  isSessionNavigationDestinationAvailable,
  replaceSessionNavigation,
  visitSessionNavigation,
} from "../src/renderer/src/sessionNavigation.js";

const allAvailable = (_sessionId: string): boolean => true;

describe("session navigation", () => {
  it("moves backward and forward through A -> B -> C", () => {
    let history = createSessionNavigationHistory("A");
    history = visitSessionNavigation(history, "B");
    history = visitSessionNavigation(history, "C");

    expect(history).toEqual({ past: ["A", "B"], current: "C", future: [] });
    expect(canGoBackSessionNavigation(history, allAvailable)).toBe(true);
    expect(canGoForwardSessionNavigation(history, allAvailable)).toBe(false);

    history = goBackSessionNavigation(history, allAvailable);
    expect(history).toEqual({ past: ["A"], current: "B", future: ["C"] });

    history = goBackSessionNavigation(history, allAvailable);
    expect(history).toEqual({ past: [], current: "A", future: ["B", "C"] });

    history = goForwardSessionNavigation(history, allAvailable);
    expect(history).toEqual({ past: ["A"], current: "B", future: ["C"] });

    history = goForwardSessionNavigation(history, allAvailable);
    expect(history).toEqual({ past: ["A", "B"], current: "C", future: [] });
  });

  it("stays at the bounds without manufacturing history", () => {
    const initial = createSessionNavigationHistory("A");
    expect(goBackSessionNavigation(initial, allAvailable)).toBe(initial);
    expect(goForwardSessionNavigation(initial, allAvailable)).toBe(initial);
    expect(canGoBackSessionNavigation(initial, allAvailable)).toBe(false);
    expect(canGoForwardSessionNavigation(initial, allAvailable)).toBe(false);
  });

  it("clears the forward branch after a new visit", () => {
    let history = createSessionNavigationHistory("A");
    history = visitSessionNavigation(history, "B");
    history = visitSessionNavigation(history, "C");
    history = goBackSessionNavigation(history, allAvailable);
    history = visitSessionNavigation(history, "D");

    expect(history).toEqual({ past: ["A", "B"], current: "D", future: [] });
    expect(canGoForwardSessionNavigation(history, allAvailable)).toBe(false);
  });

  it("treats a duplicate current visit as a no-op", () => {
    const history = visitSessionNavigation(
      createSessionNavigationHistory("A"),
      "B",
    );
    expect(visitSessionNavigation(history, "B")).toBe(history);
  });

  it("keeps home as a valid destination and replaces it for quick-start", () => {
    const available = new Set<string>();
    expect(isSessionNavigationDestinationAvailable(null, available)).toBe(true);
    expect(isSessionNavigationDestinationAvailable("missing", available)).toBe(
      false,
    );

    const home = createSessionNavigationHistory();
    const quickStarted = replaceSessionNavigation(home, "new-session");
    expect(quickStarted).toEqual({
      past: [],
      current: "new-session",
      future: [],
    });
    expect(canGoBackSessionNavigation(quickStarted, allAvailable)).toBe(false);

    const visitedHome = visitSessionNavigation(quickStarted, null);
    expect(visitedHome.current).toBeNull();
    expect(goBackSessionNavigation(visitedHome, allAvailable).current).toBe(
      "new-session",
    );

    const homeAfterBack = goBackSessionNavigation(
      visitSessionNavigation(quickStarted, "old-forward-session"),
      allAvailable,
    );
    const branchedQuickStart = replaceSessionNavigation(
      replaceSessionNavigation(homeAfterBack, null),
      "new-branch-session",
      { clearFuture: true },
    );
    expect(branchedQuickStart).toEqual({
      past: [],
      current: "new-branch-session",
      future: [],
    });
  });

  it("skips and removes stale or deleted session ids in either direction", () => {
    const available = new Set(["A", "C"]);
    let history = {
      past: [null, "A", "deleted-1", "deleted-2"],
      current: "C",
      future: [],
    } as const;

    expect(canGoBackSessionNavigation(history, available)).toBe(true);
    history = goBackSessionNavigation(history, available);
    expect(history).toEqual({ past: [null], current: "A", future: ["C"] });

    history = goBackSessionNavigation(history, available);
    expect(history).toEqual({ past: [], current: null, future: ["A", "C"] });

    available.delete("A");
    expect(canGoForwardSessionNavigation(history, available)).toBe(true);
    history = goForwardSessionNavigation(history, available);
    expect(history).toEqual({ past: [null], current: "C", future: [] });

    const staleOnly = {
      past: ["deleted-3"],
      current: "C",
      future: ["deleted-4"],
    } as const;
    expect(canGoBackSessionNavigation(staleOnly, available)).toBe(false);
    expect(canGoForwardSessionNavigation(staleOnly, available)).toBe(false);
    expect(goBackSessionNavigation(staleOnly, available).past).toEqual([]);
    expect(goForwardSessionNavigation(staleOnly, available).future).toEqual([]);
  });

  it("caps retained history at 100 destinations", () => {
    let history = createSessionNavigationHistory("session-0");
    for (let index = 1; index <= 150; index += 1) {
      history = visitSessionNavigation(history, `session-${index}`);
    }

    expect(history.past).toHaveLength(SESSION_NAVIGATION_HISTORY_LIMIT);
    expect(history.past[0]).toBe("session-50");
    expect(history.past.at(-1)).toBe("session-149");
    expect(history.current).toBe("session-150");

    for (let index = 0; index < 100; index += 1) {
      history = goBackSessionNavigation(history, allAvailable);
    }
    expect(history.current).toBe("session-50");
    expect(history.future).toHaveLength(SESSION_NAVIGATION_HISTORY_LIMIT);
    expect(goBackSessionNavigation(history, allAvailable)).toBe(history);
  });
});
