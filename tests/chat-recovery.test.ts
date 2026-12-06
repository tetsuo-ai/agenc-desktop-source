import { createElement } from "react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { expect, it } from "vitest";
import { toUiTurnEventFromNotification } from "../src/main/turn-notification.js";
import { reduceTurnExtras } from "../src/renderer/src/turnExtras.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { FINISHED_TURN } from "./timelineFixtures.js";

const warning = { turnStarted:false,eventType:"warning",turnId:"turn-1",
  payload:{cause:"provider_outage_wait",message:"deepseek is unavailable. Retrying in 30 s; 30 min of waiting left."}};
const user = {kind:"user" as const,id:"u",text:"Hello",operationId:"op",delivery:"committed" as const};
const model = "deepseek-pro";
it("16 replaces repeated outage warnings with one actionable countdown", () => {
  const event = toUiTurnEventFromNotification(warning,null,{timeline:true})!;
  expect(event.type).toBe("provider_wait");
  let state: import("../src/renderer/src/turnExtras.js").ExtrasState = {};
  for(let n=0;n<2;n++) state=reduceTurnExtras(state,{kind:"turn-event",sessionId:"s",operationId:"op",turnId:"turn-1",event}, Date.now()+n);
  const out = html(createElement(Transcript,{items:[user],timeline:true,streaming:true,timelineExtras:state.s,
    sessionKey:"s",recoveryModel:model,onRetry:()=>true,onStopForRecovery:async()=>true,onChangeModel:()=>{}}));
  expect(out.match(/Next try in/g)).toHaveLength(1);
  for(const word of ["DeepSeek","Retry now","Change model","Stop",model]) expect(out).toContain(word);
  expect(out).not.toContain("turn-ticker");
  expect(toUiTurnEventFromNotification(warning,null,{timeline:false})).toMatchObject({type:"status",text:warning.payload.message});
});
it("17 names the rejected model on a terminal provider error", () => {
  const items=[user,{kind:"error" as const,id:"e",text:"model_not_found",turnId:"turn-1"},
    {kind:"turn-result" as const,id:"r",text:"turn errored",ok:false,stopReason:"errored" as const,turnId:"turn-1"}];
  const out=html(createElement(Transcript,{items,timeline:true,streaming:false,recoveryModel:model,onChangeModel:()=>{}}));
  expect(out).toContain(model);
  expect(out).toContain("Change model");
  expect(out).not.toContain("model_not_found");
});
it("17 reads DeepSeek's own wording for an unknown model as a model refusal", () => {
  const text="deepseek error: Model Not Exist [openai_category=endpoint_not_found] Hint: Endpoint was not found.";
  const items=[user,{kind:"error" as const,id:"e",text,turnId:"turn-1"},
    {kind:"turn-result" as const,id:"r",text:"turn errored",ok:false,stopReason:"errored" as const,turnId:"turn-1"}];
  const out=html(createElement(Transcript,{items,timeline:true,streaming:false,recoveryModel:model,onChangeModel:()=>{}}));
  expect(out).toContain(model);
  expect(out).toContain("Change model");
  expect(out).not.toContain("turn errored");
});

it("30 keeps the stopped state and retry beside the owned prompt", () => {
  const items = [...FINISHED_TURN.slice(0,2), {kind:"turn-result" as const,id:"r",text:"turn interrupted",ok:true,stopReason:"stopped" as const,durationMs:6200,turnId:"turn-1"}];
  const out=html(createElement(Transcript,{items,timeline:true,streaming:false,onRetry:()=>true}));
  // Owner 2026-11-18: the row under a turn carries no time.
  expect(out).toContain(">Stopped<"); expect(out).toContain(">Retry<"); expect(out).not.toContain("6s");
  expect(out).not.toMatch(/not reported|You stopped this turn/);
});

it("17 retains a model refusal delivered separately from a generic terminal result", () => {
  const result = {kind:"turn-result" as const,id:"r",turnId:"turn-1",ok:false,stopReason:"errored" as const,text:"turn errored"};
  const extras=reduceTurnExtras({}, {kind:"turn-event",sessionId:"s",turnId:"turn-1",operationId:"op",
    event:{type:"stream_failed",reason:"deepseek error: The requested model is not supported [openai_category=endpoint_not_found]"}},100);
  const out=html(createElement(Transcript,{items:[user,result],timeline:true,streaming:false,timelineExtras:extras.s,
    recoveryModel:model,onChangeModel:()=>{}}));
  expect(out).toContain("Model unavailable");
  expect(out).toContain(model);
  expect(out).not.toContain("turn errored");
});

it("says the provider's own words on a failed turn, never the end row's marker", () => {
  const result = {kind:"turn-result" as const,id:"r",turnId:"turn-1",ok:false,stopReason:"errored" as const,text:"turn errored"};
  let extras=reduceTurnExtras({}, {kind:"turn-event",sessionId:"s",turnId:"turn-1",operationId:"op",
    event:{type:"stream_failed",reason:"The provider stopped answering."}},100);
  extras=reduceTurnExtras(extras, {kind:"turn-event",sessionId:"s",turnId:"turn-1",operationId:"op",
    event:{type:"turn_advice",code:"provider_unavailable",retryable:true,sessionUsable:true}},101);
  const out=html(createElement(Transcript,{items:[user,result],timeline:true,streaming:false,timelineExtras:extras.s}));
  expect(out).toContain("The provider stopped answering.");
  expect(out).toContain("provider_unavailable");
  expect(out).not.toContain("turn errored");
  // Nothing said why: a plain sentence, still not the marker.
  const bare=html(createElement(Transcript,{items:[user,result],timeline:true,streaming:false}));
  expect(bare).toContain("The turn failed.");
  expect(bare).not.toContain("turn errored");
});
