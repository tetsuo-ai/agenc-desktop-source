import { describe, expect, it } from "vitest";

import {
  createdSessionModelMetadata,
  defaultSessionCreationModels,
  resolveDefaultSessionModel,
} from "../src/renderer/src/defaultSessionModel.js";
import { catalogVision } from "../src/renderer/src/modelCatalog.js";
import { nativeImagesForModel } from "../src/shared/promptAttachments.js";

describe("welcome Composer session model resolution", () => {
  it("gates the first image with the displayed provider default while Core keeps default selection", () => {
    const settings = {
      defaultProvider: "meta",
      defaultModel: "",
    };
    const creation = defaultSessionCreationModels(settings, {
      defaultProvider: "meta",
      defaultModel: "muse-spark-1.1",
      providers: [{ name: "meta", defaultModel: "muse-spark-1.3" }],
    });

    // The empty request remains empty, so Core still applies its provider
    // default instead of Desktop pinning a model merely for capability checks.
    expect(creation.requested).toEqual({ provider: "meta", model: "" });
    expect(creation.displayed).toEqual({
      provider: "meta",
      model: "muse-spark-1.3",
    });

    const createdWith = createdSessionModelMetadata(
      settings,
      "meta",
      creation.displayed,
    );
    expect(createdWith).toEqual(creation.displayed);
    expect(
      nativeImagesForModel(
        ["/tmp/first-message.png"],
        catalogVision(createdWith.model, createdWith.provider),
      ),
    ).toEqual(["/tmp/first-message.png"]);
  });

  it("does not lend Core's default model to a different provider", () => {
    // Anthropic picked before a model: Core still defaults to OpenAI's gpt-5.5.
    // The chip must not read "5.5" under Anthropic, and a session must not be
    // created with that mixed pair.
    expect(
      resolveDefaultSessionModel(
        { defaultProvider: "anthropic", defaultModel: "" },
        {
          defaultProvider: "openai",
          defaultModel: "gpt-5.5",
          providers: [{ name: "openai", defaultModel: "gpt-5.5" }],
        },
      ),
    ).toEqual({ provider: "anthropic", model: "" });
    // Core's own default provider still gets Core's default model.
    expect(
      resolveDefaultSessionModel(
        { defaultProvider: "", defaultModel: "" },
        { defaultProvider: "openai", defaultModel: "gpt-5.5", providers: [] },
      ),
    ).toEqual({ provider: "openai", model: "gpt-5.5" });
  });

  it("keeps unknown provider defaults fail-closed", () => {
    const displayed = resolveDefaultSessionModel(
      { defaultProvider: "custom", defaultModel: "" },
      {
        defaultProvider: "custom",
        defaultModel: "custom-unverified-model",
        providers: [],
      },
    );
    expect(
      nativeImagesForModel(
        ["/tmp/unknown.png"],
        catalogVision(displayed.model, displayed.provider),
      ),
    ).toEqual([]);
  });
});
