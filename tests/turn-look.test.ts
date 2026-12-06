import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Transcript, latestTurnResultId, linkTargetsFrom } from "../src/renderer/src/components/Transcript.js";
import { AnswerActions, PersonActions } from "../src/renderer/src/components/timeline/TurnActions.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { DENIED_AND_PLAIN, FINISHED_TURN } from "./timelineFixtures.js";

function render(items: readonly TranscriptItem[], streaming: boolean, extra: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(Transcript, {
    items, streaming, sessionKey: "s1", cwd: "/w", turnStartedAt: 0, timeline: true, ...extra,
  }));
}

const restore = () => createElement("div", { className: "tl-restore" }, "restore control");

describe("the turn's look with the timeline switch on", () => {
  it("puts what the person attached above their words and the message's own tools under them", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u1", clientMessageId: "c1", delivery: "committed",
        text: "Does the header look right?\n\n![attachment](/w/shot.png)\nAttached file: /w/notes.md" },
      { kind: "assistant", id: "a1", text: "It lines up.", turnId: "turn-1" },
      { kind: "turn-result", id: "r1", ok: true, text: "", turnId: "turn-1", stopReason: "completed", durationMs: 2000 },
    ];
    const html = render(items, false, { userTools: restore });
    const wrap = html.slice(html.indexOf('class="msg-user-wrap"'), html.indexOf('class="msg-assistant"'));
    const bubble = wrap.indexOf('class="msg-user"');
    expect(bubble).toBeGreaterThan(0);
    expect(wrap.indexOf("tl-sent-pictures")).toBeGreaterThan(0);
    expect(wrap.indexOf("tl-sent-pictures")).toBeLessThan(bubble);
    expect(wrap.indexOf('class="file-cards"')).toBeLessThan(bubble);
    // The bubble holds the words only.
    expect(wrap.slice(bubble, wrap.indexOf("</div></div>", bubble))).not.toContain("tl-picture");
    const actions = wrap.indexOf('class="tl-person-actions"');
    expect(actions).toBeGreaterThan(bubble);
    expect(wrap.slice(actions)).toContain('aria-label="Copy"');
    expect(wrap.slice(actions)).toContain("restore control");
    expect(html).not.toContain("tl-restore-message");
  });

  it("offers copy under a person's message without a checkpoint, and nothing when there are no words", () => {
    const words = render([{ kind: "user", id: "u1", text: "Thanks", delivery: "committed" }], false);
    expect(words).toContain('class="tl-person-actions"');
    const picture = render([{ kind: "user", id: "u1", text: "![attachment](/w/shot.png)", delivery: "committed" }], false);
    expect(picture).not.toContain('class="msg-user"');
    expect(picture).not.toContain("tl-person-actions");
  });

  it("keeps the newest answer's row in view and leaves the older rows to hover and focus", () => {
    const html = render(DENIED_AND_PLAIN, false);
    const rows = html.match(/class="msg-done tl-answer-actions[^"]*"/g);
    expect(rows).toEqual(['class="msg-done tl-answer-actions"', 'class="msg-done tl-answer-actions latest"']);
    // Only the copy control (product decision, 2026-11-18): no time, duration or usage under an answer.
    expect(html).toContain('aria-label="Copy"');
    expect(html).not.toContain('aria-label="Turn usage"');
    // While a turn runs, no row is the newest.
    expect(render(DENIED_AND_PLAIN, true)).not.toContain("tl-answer-actions latest");
  });

  it("names the newest end row only when nobody has written since", () => {
    expect(latestTurnResultId(FINISHED_TURN)).toBe("r1");
    expect(latestTurnResultId(DENIED_AND_PLAIN)).toBe("r2");
    expect(latestTurnResultId([...DENIED_AND_PLAIN, { kind: "user", id: "u3", text: "One more" }])).toBeUndefined();
    expect(latestTurnResultId([])).toBeUndefined();
  });

  it("puts only copy under an answer", () => {
    // Owner 2026-11-18: under an answer only copy; no time, duration or usage.
    const row = renderToStaticMarkup(createElement(AnswerActions, { copy: "Done.", latest: true }));
    expect(row).toContain('aria-label="Copy"');
    expect(row).not.toContain("<time");
    expect(row).not.toContain("tl-usage");
    expect(renderToStaticMarkup(createElement(AnswerActions, { copy: "", latest: true }))).toBe("");
  });

  it("draws nothing under a message that offers nothing", () => {
    expect(renderToStaticMarkup(createElement(PersonActions, { text: "" }))).toBe("");
    expect(renderToStaticMarkup(createElement(PersonActions, { text: "", restore: restore() }))).toContain("restore control");
  });

  it("leaves a web link in the prose and keeps cards for pages on this computer", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u1", text: "Where are the results?", delivery: "committed" },
      { kind: "assistant", id: "a1", text: "They are on https://agenc.ag/bench today.", turnId: "turn-1" },
      { kind: "turn-result", id: "r1", ok: true, text: "", turnId: "turn-1", stopReason: "completed", durationMs: 1000 },
    ];
    const on = render(items, false);
    expect(on).toContain("https://agenc.ag/bench");
    expect(on).not.toContain("link-card");
    // With the switch off the card is drawn as before.
    const off = renderToStaticMarkup(createElement(Transcript, { items, streaming: false, sessionKey: "s1", cwd: "/w", turnStartedAt: 0 }));
    expect(off).toContain('class="link-card');
    const text = "See https://agenc.ag/bench, then open /w/dist/report.html and http://localhost:5173.";
    expect(linkTargetsFrom(text, "/w")).toEqual(["https://agenc.ag/bench", "http://localhost:5173", "/w/dist/report.html"]);
    expect(linkTargetsFrom(text, "/w", false)).toEqual(["/w/dist/report.html"]);
  });

  it("uses no long dash in what it draws", () => {
    expect(render(DENIED_AND_PLAIN, false, { userTools: restore })).not.toMatch(/—/);
  });
});
