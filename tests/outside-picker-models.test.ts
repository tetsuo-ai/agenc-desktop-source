import { expect, it } from "vitest";
import { modelForNextMessage, modelsNewestFirst, speedInEffect } from "../src/renderer/src/outsidePickerModels.js";
import type { OutsideModelCatalog, OutsideChatState } from "../src/shared/outsideAgents.js";

const catalog: OutsideModelCatalog = { harness: "claude-code", source: "cli", offersDefault: true,
  models: ["opus 4.9", "haiku 5.5", "opus 4.10"].map(label => ({ label, id: label.split(" ").join("-"), efforts: [] })),
  defaultModel: { label: "opus 5.5", efforts: [], resolvedModel: "opus-5-5" } };

it("orders mixed Claude families by numeric version without mutating the CLI list", () => {
  expect(modelsNewestFirst(catalog).map(m => m.label)).toEqual(["haiku 5.5", "opus 4.10", "opus 4.9"]);
  expect(catalog.models[0]?.label).toBe("opus 4.9");
});
it("names the next choice and the CLI default before a first turn", () => {
  expect(modelForNextMessage({ pick: { model: "haiku-5.5", effort: null }, pickPending: true,
    reportedModel: "opus-5-5" } as OutsideChatState, catalog)).toBe("haiku 5.5");
  expect(modelForNextMessage(undefined, { harness: "codex", source: "cli", offersDefault: false,
    models: [{ id: "model-a", label: "Model A", efforts: [], isDefault: true }] })).toBe("Model A");
});
it("keeps the reported model for a pending pick without one where the CLI has no default to fall back to", () => {
  const codex: OutsideModelCatalog = { harness: "codex", source: "cli", offersDefault: false,
    models: [{ id: "gpt-6.2-astra", label: "gpt 6.2 astra", efforts: ["low"] }, { id: "model-a", label: "Model A", efforts: [], isDefault: true }] };
  // An effort or speed picked alone: Codex gets no model, so the thread keeps the one it reported.
  expect(modelForNextMessage({ pick: { model: null, effort: null, speed: "priority" }, pickPending: true,
    reportedModel: "gpt-6.2-astra" } as OutsideChatState, codex)).toBe("gpt 6.2 astra");
  // Claude Code: no model passed is its own setting.
  expect(modelForNextMessage({ pick: { model: null, effort: null, speed: "fast" }, pickPending: true,
    reportedModel: "haiku-5.5" } as OutsideChatState, catalog)).toBe("opus 5.5");
});
it("names a used pick by the model the CLI reported before its list is read, as the list does", () => {
  const claude: OutsideModelCatalog = { harness: "claude-code", source: "cli", offersDefault: true,
    models: [{ id: "haiku", label: "haiku 5.5", efforts: [], resolvedModel: "claude-haiku-5-5" }] };
  const ran = { pick: { model: "haiku", effort: null }, pickPending: false, reportedModel: "claude-haiku-5-5" } as OutsideChatState;
  // After a restart the list is not read until the menu opens: the pill said "haiku", then "haiku 5.5".
  expect(modelForNextMessage(ran, null)).toBe("haiku 5.5");
  expect(modelForNextMessage(ran, claude)).toBe("haiku 5.5");
  // A pick no turn used yet, or one the CLI ran as another model, is named as picked.
  expect(modelForNextMessage({ ...ran, pickPending: true, reportedModel: "claude-opus-5-5" }, null)).toBe("haiku");
  expect(modelForNextMessage({ ...ran, reportedModel: "claude-opus-5-5" }, null)).toBe("haiku");
});
it("names the speed in effect: what the CLI reported over a pick it already ran, never a model's default for a running thread", () => {
  const speeds = [{ id: "default", label: "standard" }, { id: "priority", label: "fast" }];
  const state = (fields: Partial<OutsideChatState>) => ({ pick: null, pickPending: false, hasConversation: true, reportedModel: "gpt-6.2-astra", ...fields }) as OutsideChatState;
  // Fast was picked and a turn used it, but Codex reports standard.
  expect(speedInEffect(state({ pick: { model: null, effort: null, speed: "priority" }, reportedSpeed: "default" }), speeds, undefined)).toBe("default");
  // A pick waiting for the next message is that message's speed.
  expect(speedInEffect(state({ pick: { model: null, effort: null, speed: "priority" }, pickPending: true, reportedSpeed: "default" }), speeds, undefined)).toBe("priority");
  // A thread keeps its tier when the next message picks a model whose catalog default is another.
  expect(speedInEffect(state({ pick: { model: "gpt-6-luna", effort: "low" }, pickPending: true }), speeds, "priority")).toBe("default");
  // Before any conversation, the model's own default is what a new thread gets.
  expect(speedInEffect(state({ hasConversation: false, reportedModel: null }), speeds, "priority")).toBe("priority");
  // A pick the CLI never reported on stands.
  expect(speedInEffect(state({ pick: { model: null, effort: null, speed: "priority" } }), speeds, undefined)).toBe("priority");
  expect(speedInEffect(state({}), [], undefined)).toBeNull();
});
