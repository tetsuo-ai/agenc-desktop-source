import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";
import {
  activeToolName,
  activityVerb,
  QUIET_REASONING_HINT_MS,
  quietReasoningHint,
  rotatingPhrase,
  tickerPhraseSeed,
  turnHasActivity,
} from "../src/renderer/src/components/Transcript.js";
import { nextRevealLength } from "../src/renderer/src/components/Markdown.js";

const transcript = readFileSync(
  new URL(
    "../src/renderer/src/components/Transcript.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sessionView = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sessionRecovery = readFileSync(
  new URL("../src/renderer/src/sessionRecovery.ts", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const turnAnnouncements = readFileSync(
  new URL("../src/renderer/src/components/timeline/TurnAnnouncements.tsx", import.meta.url),
  "utf8",
);
const markdown = readFileSync(
  new URL("../src/renderer/src/components/Markdown.tsx", import.meta.url),
  "utf8",
);

function user(id: string, text = "hi"): TranscriptItem {
  return { kind: "user", id, text } as unknown as TranscriptItem;
}

function assistant(id: string, text: string): TranscriptItem {
  return { kind: "assistant", id, text } as unknown as TranscriptItem;
}

function tool(
  id: string,
  toolName: string,
  state: "running" | "done" = "running",
): TranscriptItem {
  return {
    kind: "tool",
    id,
    requestId: `request-${id}`,
    toolName,
    state,
  };
}

describe("transient tool activity", () => {
  it.each([
    ["functions.exec_command", "running commands"],
    ["FileRead", "reading context"],
    ["apply_patch", "editing files"],
    ["search_query", "searching"],
    ["WebFetch", "fetching sources"],
    ["browser_navigate", "browsing"],
    ["ImagineImage", "creating media"],
    ["audio.transcribe", "transcribing audio"],
    ["spawn_agent", "coordinating agents"],
    ["wait_agent", "waiting for results"],
    ["request_user_input", "waiting for input"],
    ["unknown_mcp_capability", "working"],
    ["spreadsheet", "working"],
  ])("maps %s to human copy", (toolName, label) => {
    expect(activityVerb(toolName)).toBe(label);
    expect(label).not.toContain(toolName);
  });

  it("finds a running tool through empty projection rows", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "user-1", text: "check this" },
      tool("tool-1", "search_query"),
      { kind: "assistant", id: "assistant-shell", text: "" },
      { kind: "status", id: "status-1", text: "dispatching" },
    ];
    expect(activeToolName(items, true)).toBe("search_query");
  });

  it("stops narrating tools when copy or the terminal result arrives", () => {
    const base: TranscriptItem[] = [
      { kind: "user", id: "user-1", text: "check this" },
      tool("tool-1", "FileRead"),
    ];
    expect(
      activeToolName(
        [...base, { kind: "assistant", id: "answer", text: "Done." }],
        true,
      ),
    ).toBeNull();
    expect(activeToolName(base, false)).toBeNull();
    expect(
      activeToolName(
        [
          ...base,
          { kind: "turn-result", id: "result", ok: true, text: "done" },
        ],
        true,
      ),
    ).toBeNull();
  });

  it("does not revive tools from an earlier turn or the TODO surface", () => {
    expect(
      activeToolName(
        [
          tool("old-tool", "exec_command"),
          { kind: "user", id: "user-2", text: "next" },
          tool("todo", "TodoWrite"),
        ],
        true,
      ),
    ).toBeNull();
    expect(activeToolName([tool("done", "exec_command", "done")], true)).toBeNull();
  });

  it("never mounts tool logs and preserves only their visible media", () => {
    expect(transcript).not.toContain("<ActivityGroup");
    expect(transcript).not.toContain("<AgentStack");
    expect(transcript).not.toContain('from "./ActivityGroup.js"');
    // The lane HELPER is imported for the "N agents working" ticker count,
    // but the swarm CARD itself must never render inline in the transcript.
    expect(transcript).not.toContain("<SwarmCard");
    expect(transcript).toMatch(
      /case "tool": \{[\s\S]*?const paths = mediaByItem[\s\S]*?<MediaStrip[\s\S]*?: null;/,
    );
    expect(sessionView).not.toContain('item.kind === "tool" ||');
    expect(sessionRecovery).toContain(
      'item.kind === "assistant" && item.text.trim().length > 0',
    );
  });

  it("uses an accessible crossfaded label with reduced-motion fallback", () => {
    // Outside the chat look the label itself is the polite status; in the look one turn-level
    // live region speaks for it (TurnAnnouncements), so the ticker never reads every token.
    expect(transcript).toContain('role: "status", "aria-live": "polite"');
    expect(transcript).toContain("<TransientActivityLabel text={verb} announce={!look} />");
    expect(turnAnnouncements).toContain('role="status" aria-label="Turn activity" aria-live="polite"');
    expect(styles).toMatch(
      /html:root \.ticker-activity\.tooling \.ticker-activity-ink\s*\{[^}]*color: var\(--ui-accent\)[^}]*background: none[^}]*animation: none/,
    );
    expect(transcript).toContain('className="ticker-activity-line out"');
    expect(styles).toContain("@keyframes ui-soft-exit");
    expect(styles).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?html:root \.ticker-activity-line.out \{ visibility: hidden; \}/);
  });
});

describe("ticker words", () => {
  it("keeps every activity verb lowercase", () => {
    for (const name of [
      "FileRead",
      "apply_patch",
      "functions.exec_command",
      "WebFetch",
      "spawn_agent",
      "TodoWrite",
      "unknown_mcp_capability",
    ]) {
      const verb = activityVerb(name);
      expect(verb).toBe(verb.toLowerCase());
    }
  });

  it("holds one phrase for a while, then hands over and wraps around", () => {
    const pool = ["thinking", "reasoning", "pondering"];
    expect(rotatingPhrase(pool, 0, 0)).toBe("thinking");
    expect(rotatingPhrase(pool, 7999, 0)).toBe("thinking");
    expect(rotatingPhrase(pool, 8000, 0)).toBe("reasoning");
    expect(rotatingPhrase(pool, 16000, 0)).toBe("pondering");
    expect(rotatingPhrase(pool, 24000, 0)).toBe("thinking");
    // The seed only moves the starting point.
    expect(rotatingPhrase(pool, 0, 1)).toBe("reasoning");
    expect(rotatingPhrase(pool, 0, -4)).toBe("reasoning");
    expect(rotatingPhrase([], 0, 3)).toBe("");
  });

  it("knows when the turn has done something", () => {
    expect(turnHasActivity([])).toBe(false);
    expect(turnHasActivity([user("u1")])).toBe(false);
    expect(turnHasActivity([user("u1"), assistant("a1", "  ")])).toBe(false);
    expect(turnHasActivity([user("u1"), assistant("a1", "On it.")])).toBe(true);
    expect(turnHasActivity([user("u1"), tool("t1", "FileRead")])).toBe(true);
    // A new message resets the turn, whatever happened before it.
    expect(
      turnHasActivity([user("u1"), tool("t1", "FileRead", "done"), user("u2")]),
    ).toBe(false);
  });

  it("shows a verb from the first second, never a bare ring or timer", () => {
    const ticker = transcript.slice(transcript.indexOf("function TurnTicker("));
    expect(transcript).not.toContain("<Spinner");
    expect(styles).not.toContain(".spin12");
    // The only return besides the agents mode is the verb line.
    // The chat look may lead with the AgenC mark; the verb always follows it.
    expect(ticker).toMatch(/return \(\s*(?:<>\s*)?<div className="turn-ticker">\s*(?:\{look && <span className="ticker-mark"[^\n]*\n\s*)?<TransientActivityLabel text=\{verb\}(?: announce=\{!look\})? \/>/);
    expect(transcript).not.toContain('"Writing"');
    expect(transcript).not.toContain('"Thinking"');
  });

  it("opens every turn on one phrase that holds through the turn", () => {
    const before = tickerPhraseSeed("session-1", [user("u1")]);
    // Answer text and tool calls in the same turn do not move it.
    expect(tickerPhraseSeed("session-1", [user("u1"), assistant("a1", "On it."), tool("t1", "FileRead")])).toBe(before);
    // The next message starts a new turn with the next phrase.
    expect(tickerPhraseSeed("session-1", [user("u1"), assistant("a1", "Done."), user("u2")])).toBe(before + 1);
    expect(transcript).not.toMatch(/const seed = Math\.floor\(\(startedAt/);
  });
});

describe("plan notes and live text", () => {
  it("renders a step note as an ordinary assistant message", () => {
    expect(transcript).not.toContain('? " note" : ""');
    expect(transcript).toContain('<div className="msg-assistant" key={item.id} data-item-id={item.id}>');
    expect(styles).not.toContain(".msg-assistant.note");
    const planStep = styles.slice(styles.indexOf(".status-line.plan-step {"));
    expect(planStep.slice(0, planStep.indexOf("}"))).toMatch(/border: 0/);
    expect(planStep.slice(0, planStep.indexOf("}"))).toMatch(/color: var\(--text\)/);
  });

  it("paces the reveal of a live message and lets new blocks rise in", () => {
    expect(transcript).toContain("live={streaming && lastAssistant?.id === item.id}");
    expect(markdown).toContain('className={live ? "md live" : "md"}');
    expect(styles).toMatch(/\.md\.live > \* \{\s*animation: md-block-in/);
    expect(styles).toContain("@keyframes md-block-in");
    // Never past the target, always forward while behind, at least two
    // characters a frame so a slow model still shows each token.
    expect(nextRevealLength(10, 10)).toBe(10);
    expect(nextRevealLength(12, 10)).toBe(10);
    expect(nextRevealLength(10, 11)).toBe(11);
    expect(nextRevealLength(10, 13)).toBe(12);
    // A burst of sixty characters flows in over about a dozen frames.
    let shown = 0;
    let frames = 0;
    while (shown < 60) {
      shown = nextRevealLength(shown, 60);
      frames += 1;
    }
    expect(frames).toBeGreaterThanOrEqual(8);
    expect(frames).toBeLessThanOrEqual(16);
    // A huge paste never trails by more than a long paragraph.
    expect(5000 - nextRevealLength(0, 5000)).toBeLessThanOrEqual(600);
  });
});

describe("quiet reasoning hint", () => {
  it("appears only after a long uninterrupted reasoning stretch", () => {
    expect(quietReasoningHint("thinking", QUIET_REASONING_HINT_MS - 1)).toBeNull();
    expect(quietReasoningHint("thinking", QUIET_REASONING_HINT_MS)).toBe(
      "no text yet, the model is reasoning",
    );
    expect(quietReasoningHint("writing", QUIET_REASONING_HINT_MS * 5)).toBeNull();
    expect(quietReasoningHint("tool", QUIET_REASONING_HINT_MS * 5)).toBeNull();
    expect(quietReasoningHint("override", QUIET_REASONING_HINT_MS * 5)).toBeNull();
  });
});
