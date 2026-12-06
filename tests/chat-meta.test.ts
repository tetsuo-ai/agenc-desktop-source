import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { createSessionProjection, reduceSessionProjection, materializeTranscript } from "../src/renderer/src/sessionProjection.js";
import type { TranscriptSnapshot } from "../src/shared/types.js";
import { FINISHED_TURN } from "./timelineFixtures.js";
import { turnUsageOf } from "../src/renderer/src/turnModel.js";

it("5 keeps the turn's breakdown out of the answer row and removes short-turn speed", () => {
  const html = renderToStaticMarkup(createElement(Transcript, { items: FINISHED_TURN, timeline:true, streaming:false }));
  expect(html).not.toContain("Cost not reported");
  expect(html).not.toContain("tok/s");
  // Owner 2026-11-18: under an answer only copy; the breakdown lives in Session context.
  expect(html).not.toMatch(/1,200 input/);
  expect(html).toContain("tl-answer-actions");
});

it("28 reopens a canonical result with its saved provenance and cached input", () => {
  const snapshot: TranscriptSnapshot = {schemaVersion:2,sessionId:"s",asOfSequence:3, entries:[],
    turnResults:[{turnId:"t",committedSequence:3,outcome:"completed",inputTokens:6163,outputTokens:4,totalTokens:6167}]};
  const usage = {mark:"reported" as const,input:6163,output:4,cached:4224};
  const mark = {turnId:"t",sequence:3,ok:true,timeline:{usage,durationMs:1700}};
  const loading = reduceSessionProjection(createSessionProjection(),{type:"hydrate_started",requestId:"h"});
  const ready = reduceSessionProjection(loading,{type:"hydrate_succeeded",requestId:"h",snapshot,marks:[mark]});
  const result = materializeTranscript(ready).find(item=>item.kind==="turn-result");
  expect(turnUsageOf(undefined,result)).toEqual(usage);
});

it("5 keeps a known price alongside matching reported tokens", () => {
  const extra = { key: "t", toolCalls: 0, reasoning: [], plans: [], startedAt: 0,
    calls: { count: 1, input: 100, output: 3, reasoning: 0, cached: 20 } };
  const result = { kind: "turn-result" as const, id: "r", ok: true, text: "",
    usage: { inputTokens: 100, outputTokens: 3, totalTokens: 103, costUsd: 0.0005, costKnown: true, costEstimated: true } };
  expect(turnUsageOf(extra, result)).toMatchObject({ mark: "reported", costUsd: 0.0005, costMark: "estimated" });
  expect(turnUsageOf(extra, { ...result, usage: { ...result.usage, inputTokens: 120 } }).costUsd).toBeUndefined();
});
