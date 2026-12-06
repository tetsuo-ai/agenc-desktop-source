import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EMPTY_RUNTIME_INVENTORY, type RuntimeReadiness } from "../src/shared/firstRun.js";
import {
  StartupLoadingView,
  startupLoadingPhrase,
  startupLoadingProblem,
} from "../src/renderer/src/components/StartupLoading.js";

const all = { health: true, providers: true, sessions: true, plugins: true, skills: true };
const readiness = (phase: RuntimeReadiness["phase"], inventory = EMPTY_RUNTIME_INVENTORY, detail: string | null = null): RuntimeReadiness =>
  ({ phase, detail, inventory });

afterEach(() => vi.unstubAllGlobals());

describe("the startup curtain", () => {
  it("names the next thing it is waiting for, in lowercase", () => {
    expect(startupLoadingPhrase(readiness("starting"))).toBe("starting agenc");
    expect(startupLoadingPhrase(readiness("hydrating"))).toBe("checking agenc");
    expect(startupLoadingPhrase(readiness("hydrating", { ...EMPTY_RUNTIME_INVENTORY, health: true }))).toBe("loading your sessions");
    expect(startupLoadingPhrase(readiness("hydrating", { ...all, providers: false, plugins: false }))).toBe("loading your providers");
    expect(startupLoadingPhrase(readiness("hydrating", { ...all, plugins: false }))).toBe("loading plugins");
    expect(startupLoadingPhrase(readiness("hydrating", { ...all, skills: false }))).toBe("loading skills");
    expect(startupLoadingPhrase(readiness("hydrating", all))).toBe("almost ready");
    for (const phrase of ["starting agenc", "loading your sessions", "almost ready"]) {
      expect(phrase).toBe(phrase.toLowerCase());
    }
  });

  it("shows why Core did not start, and nothing while it is only loading", () => {
    expect(startupLoadingProblem(readiness("starting", EMPTY_RUNTIME_INVENTORY, "daemon start exited with code 1"))).toBe("daemon start exited with code 1");
    expect(startupLoadingProblem(readiness("hydrating", EMPTY_RUNTIME_INVENTORY, "reading sessions"))).toBeNull();
    expect(startupLoadingProblem(null)).toBeNull();
  });

  it("draws the mark and the phrase, keeps the window controls, and offers a way out only when stuck", () => {
    vi.stubGlobal("window", { agenc: { platform: "linux" } });
    const view = (props: Partial<Parameters<typeof StartupLoadingView>[0]>) => renderToStaticMarkup(createElement(StartupLoadingView, {
      phrase: "loading your sessions", problem: null, offerWayOut: false, leaving: false, onRetry: () => {}, onOpenAnyway: () => {}, ...props,
    }));
    const loading = view({});
    expect(loading).toContain("startup-loading");
    expect(loading).toContain("loading your sessions");
    expect(loading).toContain("win-controls");
    expect(loading).not.toContain("Try again");
    const failed = view({ problem: "daemon start exited with code 1" });
    expect(failed).toContain("daemon start exited with code 1");
    expect(failed).toContain("Try again");
    expect(failed).toContain("Open anyway");
    expect(view({ offerWayOut: true })).toContain("Open anyway");
    expect(view({ leaving: true })).toContain('data-leaving="true"');
    // The first frame, before main answers, is the curtain without text.
    expect(view({ phrase: null })).not.toContain("ticker-activity");
  });
});
