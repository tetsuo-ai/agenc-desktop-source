import { expect, it } from "vitest";
import { displayTableCsv } from "./displaySpec.js";
import { modelsForProvider, formatModelName, isModelUnavailable, compactComposerModelLabel } from "./modelCatalog.js";
import { shortModelName } from "./modelNames.js";
import { goalStageLabel } from "./components/GoalStageLine.js";
import { parseSubagentLimits } from "./subagentLimits.js";

const names = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype"];

it("falls back to text for unknown model and stage labels", () => {
  for (const name of names) {
    expect(modelsForProvider(name)).toEqual([]);
    expect(isModelUnavailable("unknown", name)).toBe(false);
    expect(typeof formatModelName(name)).toBe("string");
    expect(typeof formatModelName(`${name}/model`)).toBe("string");
    expect(typeof shortModelName(name)).toBe("string");
    expect(typeof compactComposerModelLabel("openai", name)).toBe("string");
    expect(goalStageLabel(name)).toBe(name);
  }
  expect(modelsForProvider("openai").length).toBeGreaterThan(0);
  expect(goalStageLabel("workflow.plan")).toBe("planning the change");
});

it("exports missing special-name table cells as empty and preserves own cells", () => {
  const table = { version: 1 as const, title: "Keys", columns: names.map(key => ({ key, label: key })),
    rows: [{}, Object.fromEntries(names.map(name => [name, "own"]))] };
  expect(displayTableCsv(table).split("\r\n").slice(1)).toEqual([
    names.map(() => '""').join(","), names.map(() => '"own"').join(","),
  ]);
});

it("keeps special provider names as own subagent limit keys", () => {
  const limits = parseSubagentLimits(JSON.stringify(Object.fromEntries(names.map(name => [name, { effort: "low" }]))))!;
  expect(Object.getPrototypeOf(limits)).toBeNull();
  for (const name of names) {
    expect(Object.hasOwn(limits, name)).toBe(true);
    expect(limits[name]).toEqual({ effort: "low" });
  }
});
