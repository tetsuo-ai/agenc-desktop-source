/**
 * The first-run splash: centring, bar travel, and caption cross-fade.
 *
 * The layout assertions read styles.css directly because the defect was in
 * the stylesheet, not the markup: five elements were pinned to absolute
 * pixels that only centre when the stage happens to be 758px wide, while the
 * title, caption and handwriting centre on the real width. On any other
 * window size the logo and the bar sat off-axis from the text.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  FIRST_RUN_BAR_PERCENT_PER_SECOND,
  FIRST_RUN_WAY_OUT_LINES,
  PreparingPhase,
  advanceBarPercent,
  captionExitDuration,
  captionWords,
  firstRunWayOut,
  nextCaptionState,
  type CaptionState,
} from "./FirstRunFlow.js";
import {
  EMPTY_RUNTIME_INVENTORY,
  RUNTIME_LOADING_DETAIL,
  RUNTIME_PLANNED_DISCONNECTS,
  RUNTIME_RECONNECTING_DETAIL,
} from "../../../shared/firstRun.js";
import { firstRunProgressView } from "../firstRunProgress.js";

const CSS = readFileSync(
  fileURLToPath(new URL("../../styles.css", import.meta.url)),
  "utf8",
);

const WITHOUT_COMMENTS = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * Every declaration block whose selector list contains this exact selector,
 * in source order. Grouped rules count: `.a, .b { }` declares both, and
 * reading only the first match would miss what a later rule overrides.
 */
function ruleBodies(selector: string): readonly string[] {
  const bodies: string[] = [];
  const rules = /([^{}]+)\{([^}]*)\}/g;
  for (const match of WITHOUT_COMMENTS.matchAll(rules)) {
    const selectors = (match[1] ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (selectors.includes(selector)) bodies.push(match[2] ?? "");
  }
  expect(bodies.length, `rule not found: ${selector}`).toBeGreaterThan(0);
  return bodies;
}

function ruleBody(selector: string): string {
  return ruleBodies(selector).join("\n");
}

/** The winning value, i.e. the last one declared. */
function declaration(selector: string, property: string): string | undefined {
  let value: string | undefined;
  for (const body of ruleBodies(selector)) {
    const pattern = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, "gm");
    for (const found of body.matchAll(pattern)) value = found[1]?.trim();
  }
  return value;
}

describe("first-run splash layout", () => {
  // Absolutely positioned decoration that carries a fixed pixel width. Each
  // must centre on the stage's own middle, whatever width that is.
  const CENTRED_BY_MARGIN = [
    [".first-run-welcome-glow", 220],
    [".first-run-welcome-logo-entry", 132],
    [".first-run-preparing-glow", 150],
  ] as const;

  // The preparing stack. These used to be pinned with `top`/`left` measured
  // on the approved 620x760 design; the app renders 668 tall, so the group
  // sat high with an empty band under it.
  const CENTRED_BY_FLEX = [
    ".first-run-preparing-logo",
    ".first-run-preparing h1",
    ".first-run-progress",
    ".first-run-preparing > p",
  ] as const;

  it("centres fixed-width decoration on the stage at any width", () => {
    for (const [selector, width] of CENTRED_BY_MARGIN) {
      expect(declaration(selector, "width"), selector).toBe(`${width}px`);
      expect(declaration(selector, "left"), selector).toBe("50%");
      // margin-left, not translateX: each already owns its transform for the
      // entrance animation.
      expect(declaration(selector, "margin-left"), selector).toBe(
        `-${width / 2}px`,
      );
    }
  });

  it("lays the preparing stack out as a centred column", () => {
    expect(declaration(".first-run-preparing", "display")).toBe("flex");
    expect(declaration(".first-run-preparing", "flex-direction")).toBe("column");
    expect(declaration(".first-run-preparing", "align-items")).toBe("center");
    expect(declaration(".first-run-preparing", "justify-content")).toBe("center");
    for (const selector of CENTRED_BY_FLEX) {
      // No pin of any kind: the column places them.
      expect(declaration(selector, "top"), selector).toBeUndefined();
      expect(declaration(selector, "left"), selector).toBeUndefined();
      expect(declaration(selector, "position"), selector).toBeUndefined();
    }
  });

  it("keeps the design's own rhythm between the stacked elements", () => {
    expect(declaration(".first-run-preparing-logo", "margin")).toBe("0 0 43px");
    expect(declaration(".first-run-preparing h1", "margin")).toBe("0 0 40px");
    expect(declaration(".first-run-progress", "margin")).toBe("0 0 23px");
  });

  it("leaves no absolute pixel offset that assumes a 758px stage", () => {
    for (const [selector] of CENTRED_BY_MARGIN) {
      expect(declaration(selector, "left"), selector).not.toMatch(/px$/u);
    }
  });

  it("keeps the title and caption spanning the column so text can centre", () => {
    for (const selector of [".first-run-preparing h1", ".first-run-preparing > p"]) {
      expect(declaration(selector, "text-align"), selector).toBe("center");
      expect(declaration(selector, "width"), selector).toBe("100%");
    }
  });

  it("has no speech model line: setup no longer downloads one", () => {
    expect(CSS).not.toContain(".first-run-progress-detail");
    expect(CSS).not.toContain(".first-run-whisper-error");
  });

  it("lets a real click reach the way-out buttons inside the window's drag region", () => {
    // The whole root drags the window. A script's click() skips that hit
    // test, so only the stylesheet says whether a person can press these.
    expect(declaration(".first-run-root", "-webkit-app-region")).toBe("drag");
    expect(declaration(".first-run-problem", "-webkit-app-region")).toBe("no-drag");
    expect(declaration(".first-run-button", "-webkit-app-region")).toBe("no-drag");
  });

  it("draws the way out in the setup surface's own palette, whatever the app theme", () => {
    // The surface is black in every theme. The app theme's tokens put dark
    // text on it once a light theme was saved.
    for (const selector of [".first-run-problem", ".first-run-button"]) {
      expect(ruleBody(selector), selector).not.toMatch(/var\(--(?:text|text-secondary|border|hover|bg)\)/u);
    }
    expect(declaration(".first-run-button", "color")).toBe("var(--first-run-primary)");
    for (const state of [":hover", ":active", ":focus-visible"]) {
      expect(ruleBody(`.first-run-button${state}`), state).not.toBe("");
    }
  });

  it("writes nothing under the bar but the one caption line", () => {
    // Owner, 2026-11-22: a failed setup showed two lines of Core's words
    // under the bar. The way out is the caption line and two buttons now.
    expect(CSS).not.toContain(".first-run-problem-detail");
    expect(CSS).not.toContain(".first-run-problem-hint");
    expect(CSS).not.toContain(".first-run-problem p");
    expect(CSS).not.toContain('data-problem="true"');
    // The caption line cannot wrap into a second one.
    expect(declaration(".first-run-preparing > p", "white-space")).toBe("nowrap");
    expect(declaration(".first-run-preparing > p", "overflow")).toBe("hidden");
  });

  it("does not ease the bar in CSS, because a frame loop drives it", () => {
    // A transition here would fight the per-frame paint and put the steps back.
    expect(ruleBody(".first-run-progress span")).not.toContain("transition");
  });

  it("fades the caption out as well as in", () => {
    expect(CSS).toContain("@keyframes first-run-status-in");
    expect(CSS).toContain("@keyframes first-run-status-out");
    expect(ruleBody(".first-run-status-text.is-leaving .first-run-status-word")).toContain(
      "first-run-status-out",
    );
    expect(ruleBody(".first-run-status-word")).toContain("660ms");
    expect(ruleBody(".first-run-status-word")).toContain("--word-enter-delay");
    expect(ruleBody(".first-run-status-text.is-leaving .first-run-status-word")).toContain("--word-exit-delay");
    // The outgoing and incoming lines share one row rather than stacking.
    expect(declaration(".first-run-status-line", "position")).toBe("relative");
    expect(declaration(".first-run-status-text", "position")).toBe("absolute");
  });
});

describe("first-run palette", () => {
  // Sliced from the raw stylesheet: WITHOUT_COMMENTS has already lost the
  // section marker that ends the block.
  const FIRST_RUN_BLOCK = CSS.slice(
    CSS.indexOf(".first-run-root {"),
    CSS.indexOf(".app {"),
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  /** How far apart a colour's channels are. 0 is a pure grey. */
  function chroma(r: number, g: number, b: number): number {
    return Math.max(r, g, b) - Math.min(r, g, b);
  }

  function colours(css: string): { text: string; chroma: number }[] {
    const found: { text: string; chroma: number }[] = [];
    for (const m of css.matchAll(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/g)) {
      found.push({
        text: m[0],
        chroma: chroma(Number(m[1]), Number(m[2]), Number(m[3])),
      });
    }
    for (const m of css.matchAll(/#([0-9a-f]{6})\b/gi)) {
      const hex = m[1]!;
      found.push({
        text: m[0],
        chroma: chroma(
          parseInt(hex.slice(0, 2), 16),
          parseInt(hex.slice(2, 4), 16),
          parseInt(hex.slice(4, 6), 16),
        ),
      });
    }
    return found;
  }

  it("is black glass: nothing in the setup sequence carries a hue", () => {
    // The ambient wash used to be violet, rgba(112, 76, 168, .38) and
    // rgba(96, 72, 139, .28), a chroma of 92 and 67. Everything here is now
    // black and white; the only spread left is the slight cool cast on the
    // secondary text, which is what a neutral UI grey looks like.
    const saturated = colours(FIRST_RUN_BLOCK).filter(
      (colour) => colour.chroma > 24,
    );
    expect(saturated.map((colour) => colour.text)).toEqual([]);
  });

  it("sits on true black", () => {
    expect(declaration(".first-run-root", "--first-run-bg")).toBe("#000");
  });

  it("keeps the glass pane translucent rather than painted on", () => {
    const glass = ruleBody(".first-run-glass");
    expect(glass).toContain("backdrop-filter");
    expect(declaration(".first-run-glass", "background")).toBe(
      "rgba(255, 255, 255, 0.05)",
    );
  });
});

describe("bar travel", () => {
  it("moves at a constant rate instead of jumping to the milestone", () => {
    // A tenth of a second buys a tenth of the rate, no matter how far away
    // the milestone is. This is what turns six steps into one movement.
    expect(advanceBarPercent(0, 100, 0.1)).toBeCloseTo(
      FIRST_RUN_BAR_PERCENT_PER_SECOND * 0.1,
      5,
    );
    expect(advanceBarPercent(0, 20, 0.1)).toBeCloseTo(
      FIRST_RUN_BAR_PERCENT_PER_SECOND * 0.1,
      5,
    );
  });

  it("settles exactly on the milestone without overshooting", () => {
    expect(advanceBarPercent(19, 20, 1)).toBe(20);
    expect(advanceBarPercent(99.9, 100, 10)).toBe(100);
    expect(advanceBarPercent(50, 50, 1)).toBe(50);
  });

  it("clamps a long frame so a backgrounded window does not snap forward", () => {
    // 30s asleep must not become a 1000% leap.
    const afterLongGap = advanceBarPercent(0, 100, 30);
    expect(afterLongGap).toBeCloseTo(FIRST_RUN_BAR_PERCENT_PER_SECOND * 0.25, 5);
    expect(afterLongGap).toBeLessThan(100);
  });

  it("ignores a negative or non-finite frame time", () => {
    expect(advanceBarPercent(40, 100, -5)).toBe(40);
    expect(advanceBarPercent(40, 100, 0)).toBe(40);
  });

  it("can come back down if readiness regresses", () => {
    expect(advanceBarPercent(80, 40, 0.1)).toBeCloseTo(
      80 - FIRST_RUN_BAR_PERCENT_PER_SECOND * 0.1,
      5,
    );
  });

  it("reaches the end of a cold start in a few seconds", () => {
    let percent = 0;
    let frames = 0;
    while (percent < 100 && frames < 600) {
      percent = advanceBarPercent(percent, 100, 1 / 60);
      frames += 1;
    }
    expect(percent).toBe(100);
    expect(frames / 60).toBeLessThan(4);
  });
});

describe("caption word ripple", () => {
  const start: CaptionState = { current: "getting things ready", leaving: null, enterDelayMs: 0 };

  it("keeps the outgoing caption so it has something to fade out", () => {
    expect(nextCaptionState(start, "bringing your tools together", true)).toEqual({
      current: "bringing your tools together",
      leaving: "getting things ready",
      enterDelayMs: 476,
    });
  });

  it("drops the outgoing caption when motion is reduced", () => {
    expect(nextCaptionState(start, "bringing your tools together", false)).toEqual({
      current: "bringing your tools together",
      leaving: null,
      enterDelayMs: 0,
    });
  });

  it("is a no-op for the same label, so a re-render does not re-fade", () => {
    expect(nextCaptionState(start, "getting things ready", true)).toBe(start);
  });

  it("waits for the last outgoing word and ignores extra whitespace", () => {
    expect(captionWords("  setting  up\n the essentials ")).toEqual(["setting", "up", "the", "essentials"]);
    expect(captionExitDuration("setting up the essentials")).toBe(504);
    expect(captionExitDuration("")).toBe(420);
  });

  it("clears an in-flight exit immediately when motion is disabled", () => {
    const pending = nextCaptionState(start, "preparing your workspace", true);
    expect(nextCaptionState(pending, pending.current, false)).toEqual({
      current: "preparing your workspace", leaving: null, enterDelayMs: 0,
    });
  });
});

describe("setup's way out when Core cannot start", () => {
  // Windows, Core 0.19.14: the launcher was refused, so Core never started and
  // the preparing screen had no exit (the person had to write first-run.json).
  const refused = "Unsupported Windows CLI wrapper; install a current AgenC Core or configure its Node script";
  // 0.1.13 showed this one under the bar when the speech engine was missing.
  const whisper = "Whisper's local engine is unavailable. Check the local runtime and Whisper installation, then retry setup.";
  const pluginRead = "Installed plugins unavailable: the plugin registry could not be read at /Users/someone/.agenc/plugins";
  const starting = (detail: string | null) => ({ phase: "starting" as const, detail, inventory: EMPTY_RUNTIME_INVENTORY });

  const hydrating = (detail: string | null) => ({ phase: "hydrating" as const, detail,
    inventory: { ...EMPTY_RUNTIME_INVENTORY, health: true, providers: true, sessions: true } });

  /** Words that belong in the log, never on this screen. */
  const TECHNICAL = /core|daemon|runtime|engine|whisper|speech|model|plugin|inventor|registry|[/\\]|[A-Z]{3,}_|\.agenc|\bcli\b|error|unavailable|install/iu;

  it("offers it at once when Core's last start failed, in one plain line", () => {
    expect(firstRunWayOut(starting(refused), true)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.paused });
    expect(firstRunWayOut(starting(whisper), true)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.paused });
  });

  it("offers it after the patience runs out even when Core said nothing", () => {
    expect(firstRunWayOut(starting(null), true)).toBeNull();
    expect(firstRunWayOut(starting(null), false)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.slow });
    expect(firstRunWayOut(hydrating(RUNTIME_LOADING_DETAIL), true)).toBeNull();
    expect(firstRunWayOut(hydrating(RUNTIME_LOADING_DETAIL), false)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.slow });
  });

  it("stays paused through Core's own retries until Core gets further", () => {
    // Each retry clears the reason while it runs: the line and its buttons
    // must not flicker back to a step caption every five seconds.
    expect(firstRunWayOut(starting(null), true, true)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.paused });
    expect(firstRunWayOut(starting(RUNTIME_RECONNECTING_DETAIL), true, true)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.paused });
    expect(firstRunWayOut(hydrating(RUNTIME_LOADING_DETAIL), true, true)).toBeNull();
    const inventory = { health: true, providers: true, sessions: true, plugins: true, skills: true };
    expect(firstRunWayOut({ phase: "ready", detail: null, inventory }, false, true)).toBeNull();
  });

  it("does not call a reconnect a failure", () => {
    expect(firstRunWayOut(starting(RUNTIME_RECONNECTING_DETAIL), true)).toBeNull();
    expect(firstRunWayOut(starting(RUNTIME_RECONNECTING_DETAIL), false)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.slow });
    // Try again drops Core on purpose first ("reconnecting"): setup goes back
    // to its captions while Core starts again, instead of pausing at once.
    for (const reason of RUNTIME_PLANNED_DISCONNECTS) {
      expect(firstRunWayOut(starting(reason), true), reason).toBeNull();
    }
  });

  it("knows every reason the main process drops Core on purpose", () => {
    const daemon = readFileSync(fileURLToPath(new URL("../../../main/daemon.ts", import.meta.url)), "utf8");
    const reasons = [...daemon.matchAll(/#disconnect\("([^"]+)"\)/gu)].map((match) => match[1]);
    expect(reasons.length).toBeGreaterThan(0);
    expect([...new Set(reasons)].sort()).toEqual([...RUNTIME_PLANNED_DISCONNECTS].sort());
  });

  it("pauses on a read Core keeps failing once the patience runs out", () => {
    // Core answered, then its plugin inventory failed. Core retries each
    // poll, so it gets the minute.
    expect(firstRunWayOut(hydrating(pluginRead), true)).toBeNull();
    expect(firstRunWayOut(hydrating(pluginRead), false)).toEqual({ line: FIRST_RUN_WAY_OUT_LINES.paused });
  });

  it("words every line as the captions do: one short lowercase line, nothing technical", () => {
    for (const line of Object.values(FIRST_RUN_WAY_OUT_LINES)) {
      expect(line).toBe(line.toLowerCase());
      expect(line).not.toMatch(/[–—]|\.{3}|…|\n/u);
      expect(line, line).not.toMatch(TECHNICAL);
      expect(line.length, line).toBeLessThanOrEqual(40);
    }
    expect(FIRST_RUN_WAY_OUT_LINES.paused).toBe("setup paused. let's try that again.");
  });

  it("never offers it once Core is ready", () => {
    const inventory = { health: true, providers: true, sessions: true, plugins: true, skills: true };
    expect(firstRunWayOut({ phase: "ready", detail: null, inventory }, false)).toBeNull();
  });

  it("shows the one line and the two buttons, and none of Core's words", () => {
    const cases = [
      { readiness: starting(refused), patient: true, stage: 0 },
      { readiness: starting(whisper), patient: true, stage: 0 },
      { readiness: hydrating(pluginRead), patient: false, stage: 3 },
    ];
    for (const { readiness, patient, stage } of cases) {
      const wayOut = firstRunWayOut(readiness, patient);
      const html = renderToStaticMarkup(createElement(PreparingPhase, {
        animate: false, onTryAgain: () => {}, onOpenAnyway: () => {},
        wayOut, progress: firstRunProgressView(stage, wayOut?.line ?? null),
      }));
      // The caption says the line instead of a step that is not running.
      expect(html).toContain('aria-valuetext="setup paused. let&#x27;s try that again."');
      expect(html).not.toContain("getting things ready");
      expect(html).not.toContain("bringing your tools together");
      expect(html).toContain('class="first-run-button">try again</button>');
      expect(html).toContain('class="first-run-button">open anyway</button>');
      expect(html).not.toContain("btn-secondary");
      // Under the bar: the line (read once, drawn word by word) and the
      // buttons. Nothing else is written.
      const text = [...html.matchAll(/>([^<]+)</gu)].map((match) => match[1]!.trim()).filter(Boolean);
      const words = FIRST_RUN_WAY_OUT_LINES.paused.replace("'", "&#x27;");
      expect(text).toEqual(["preparing agenc", words, ...words.split(" "), "try again", "open anyway"]);
      expect(html).not.toMatch(/whisper|core|runtime|daemon|engine|plugin|registry|unavailable/iu);
    }
    const waiting = renderToStaticMarkup(createElement(PreparingPhase, {
      animate: false, onTryAgain: () => {}, onOpenAnyway: () => {}, wayOut: null, progress: firstRunProgressView(0),
    }));
    expect(waiting).not.toContain("open anyway");
    expect(waiting).toContain('aria-valuetext="getting things ready"');
  });
});
