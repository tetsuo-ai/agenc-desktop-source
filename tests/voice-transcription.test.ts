import { describe, expect, it } from "vitest";

import { VoiceTranscriptionGenerations } from "../src/renderer/src/voiceTranscription.js";

describe("voice transcription request generations", () => {
  it("rejects an older deferred result after the same path is retried", async () => {
    const requests = new VoiceTranscriptionGenerations();
    const path = "/picked/interview.mp3";
    let resolveFirst!: (value: string) => void;
    let resolveSecond!: (value: string) => void;
    const firstDeferred = new Promise<string>((resolve) => {
      resolveFirst = resolve;
    });
    const secondDeferred = new Promise<string>((resolve) => {
      resolveSecond = resolve;
    });

    const firstGeneration = requests.begin(path);
    const first = firstDeferred.then((value) =>
      requests.isCurrent(path, firstGeneration) ? value : null,
    );
    requests.invalidate(path);
    const secondGeneration = requests.begin(path);
    const second = secondDeferred.then((value) =>
      requests.isCurrent(path, secondGeneration) ? value : null,
    );

    resolveSecond("new transcript");
    resolveFirst("stale transcript");

    await expect(second).resolves.toBe("new transcript");
    await expect(first).resolves.toBeNull();
  });
});
