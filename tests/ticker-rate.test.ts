import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  liveStreamedChars,
  streamedTokenRate,
  TICKER_RATE_MIN_SPAN_MS,
  TICKER_RATE_WINDOW_MS,
  tickerMetric,
  tokenCountText,
} from "../src/renderer/src/components/Transcript.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";

const transcript = readFileSync(
  new URL("../src/renderer/src/components/Transcript.tsx", import.meta.url),
  "utf8",
);

describe("the ticker's rate", () => {
  it("never shows a Goal run's usage as a speed", () => {
    // A Goal run's count is its usage ledger: one plan call of 41,680
    // tokens (its whole prompt plus output) booked inside the 8-second
    // window read as "thinking · 19s · 5210 tok/s".
    const booked = streamedTokenRate([{ t: 0, tokens: 0 }], TICKER_RATE_WINDOW_MS, 41_680);
    expect(booked).toBe(5210);
    expect(tickerMetric({ tokens: 41_680, rate: booked, runTokens: true })).toEqual({
      kind: "count",
      value: 41_680,
    });
  });

  it("passes the run's count as run tokens, never as streamed text", () => {
    const ticker = transcript.slice(transcript.indexOf("function TurnTicker("));
    expect(ticker).toMatch(/runTokens: tokensOverride !== undefined/);
  });

  it("waits for a window long enough to be a speed", () => {
    // The first chunk of a turn: 30 tokens 50 ms after the first sample read
    // as 600 tok/s.
    expect(streamedTokenRate([{ t: 1000, tokens: 10 }], 1050, 40)).toBeUndefined();
    expect(
      streamedTokenRate([{ t: 1000, tokens: 10 }], 1000 + TICKER_RATE_MIN_SPAN_MS - 1, 40),
    ).toBeUndefined();
    const rate = streamedTokenRate([{ t: 1000, tokens: 10 }], 3000, 110);
    expect(rate).toBe(50);
    expect(tickerMetric({ tokens: 110, rate, runTokens: false })).toEqual({ kind: "rate", value: 50 });
  });

  it("shows the count while there is no readable speed", () => {
    expect(tickerMetric({ tokens: 110, rate: undefined, runTokens: false })).toEqual({
      kind: "count",
      value: 110,
    });
    expect(tickerMetric({ tokens: 110, rate: 0.2, runTokens: false })).toEqual({
      kind: "count",
      value: 110,
    });
    // Text that shrank (a new message began) is not a negative speed.
    expect(streamedTokenRate([{ t: 0, tokens: 500 }], 4000, 20)).toBe(0);
  });

  it("shows nothing before the first token", () => {
    expect(tickerMetric({ tokens: 0, rate: undefined, runTokens: false })).toBeNull();
    expect(tickerMetric({ tokens: 0, rate: undefined, runTokens: true })).toBeNull();
  });
});

describe("the ticker's token count", () => {
  // Desktop review 2026-11-18: a new turn's ticker started at "thinking · 0s · 79 tokens",
  // the previous answer's size, and said "1 tokens".
  const previous: TranscriptItem[] = [
    { kind: "user", id: "u1", text: "Plan it." },
    { kind: "assistant", id: "a1", text: "x".repeat(316) },
    { kind: "turn-result", id: "r1", ok: true, text: "" },
  ] as TranscriptItem[];

  it("counts nothing for a new turn that has not written yet", () => {
    expect(liveStreamedChars([...previous, { kind: "user", id: "u2", text: "Go on." } as TranscriptItem], true)).toBe(0);
    // A turn Core started on its own has no message from the person: it starts after the last end.
    expect(liveStreamedChars(previous, true)).toBe(0);
  });

  it("counts what the running turn wrote, past an empty shell after a tool call", () => {
    const running = [...previous, { kind: "user", id: "u2", text: "Go on." }, { kind: "assistant", id: "a2", text: "Writing it" },
      { kind: "tool", id: "t1", requestId: "c1", toolName: "exec_command", state: "running" }, { kind: "assistant", id: "a3", text: "  " }] as TranscriptItem[];
    expect(liveStreamedChars(running, true)).toBe("Writing it".length);
    expect(liveStreamedChars(running, false)).toBe(0);
  });

  it("says token once and tokens otherwise", () => {
    expect(tokenCountText(1)).toBe("1 token");
    expect(tokenCountText(0)).toBe("0 tokens");
    expect(tokenCountText(12)).toBe("12 tokens");
    expect(tokenCountText(1_200)).toBe("1.2k tokens");
  });
});
