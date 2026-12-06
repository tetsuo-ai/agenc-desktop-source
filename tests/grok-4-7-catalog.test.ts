import { expect, it } from "vitest";
import { MODEL_CATALOG, catalogContextWindow, catalogEfforts, catalogDefaultEffort, catalogLabel, catalogVision, compactComposerModelLabel } from "../src/renderer/src/modelCatalog.js";
it("offers Grok 4.7 with the Core context, modalities and reasoning controls", () => {
  expect(MODEL_CATALOG.grok[0].model).toBe("grok-4.6");
  expect(catalogLabel("grok-4.7", "grok")).toBe("Grok 4.7");
  expect(compactComposerModelLabel("grok", "grok-4.7")).toBe("grok 4.7");
  expect(catalogContextWindow("grok-4.7", "grok")).toBe(500_000);
  expect(catalogVision("grok-4.7", "grok")).toBe(true);
  expect(catalogEfforts("grok-4.7", "grok")?.levels).toEqual(["low", "medium", "high", "xhigh"]);
  expect(catalogDefaultEffort("grok-4.7", "grok")).toBe("high");
  expect(catalogEfforts("grok-4.6", "grok")?.levels).toEqual(["low", "medium", "high", "xhigh"]);
  expect(catalogEfforts("grok-4.5", "grok")?.levels).toEqual(["low", "medium", "high"]);
});
