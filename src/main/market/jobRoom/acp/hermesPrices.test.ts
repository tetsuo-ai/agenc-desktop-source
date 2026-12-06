import { describe, expect, it } from "vitest";
import { DEEPSEEK_MODELS, DEEPSEEK_MODEL_ALIASES } from "../../../../shared/deepseekModels.js";
import { HERMES_JOB_PROVIDERS, hermesJobProfile, hermesJobRefusal } from "./hermesJob.js";

/**
 * L11-2: Hermes's DeepSeek price rows are exactly the names Core's native DeepSeek registry lists at the pinned Core
 * (the generated `deepseekModels.ts`): its models and its saved-API aliases. `deepseek-chat` and `deepseek-reasoner` are
 * not in that registry, so they stay unpriced and the row says so.
 */
describe("Hermes's DeepSeek price rows follow Core's registry", () => {
  const priced = Object.keys(HERMES_JOB_PROVIDERS.deepseek!.models).sort();
  const registry = [...DEEPSEEK_MODELS, ...DEEPSEEK_MODEL_ALIASES].map((entry) => entry.model).sort();
  it("prices every model and alias the registry lists, and nothing it does not", () => {
    expect(priced).toEqual(registry);
  });
  it("leaves deepseek-chat and deepseek-reasoner unpriced, with the plain row", () => {
    for (const model of ["deepseek-chat", "deepseek-reasoner"]) {
      expect(hermesJobProfile("deepseek", model)).toBeNull();
      expect(hermesJobRefusal("deepseek", model)).toMatch(/no price/);
    }
  });
});
