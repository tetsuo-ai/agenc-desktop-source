import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { modelAppToolNote } from "../src/renderer/src/modelAppToolAvailability.js";

describe("model picker app tool availability", () => {
  it("explains each Grok route that cannot receive client tools", () => {
    expect(modelAppToolNote("grok", "grok-4.20-multi-agent-0309")).toBe("No app tools. This model uses xAI server tools.");
    expect(modelAppToolNote("grok", "grok-composer-2.5-fast")).toBe("No app tools. Composer runs its own tools.");
    expect(modelAppToolNote("grok", "grok-4.6")).toBeNull();
    expect(modelAppToolNote("openrouter", "grok-4.20-multi-agent-0309")).toBeNull();
  });
  it("renders the explanation directly beneath the model name", () => {
    const picker = readFileSync(new URL("../src/renderer/src/components/ModelPickerDialog.tsx", import.meta.url), "utf8");
    expect(picker).toContain("modelAppToolNote(providerId, model.id)");
    expect(picker).toContain("mp-row-app-tools");
  });
});
