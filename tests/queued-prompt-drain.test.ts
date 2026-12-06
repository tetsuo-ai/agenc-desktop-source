import { describe, expect, it, vi } from "vitest";

import { nextQueuedPrompt } from "../src/renderer/src/queuedPromptDrain.js";
import { editQueuedMessage } from "../src/renderer/src/components/QueuedMessages.js";
import { imageAttachmentPathsFromContent } from "../src/renderer/src/audioNotes.js";
import {
  imagePathFallbackPromptText,
  nativeImageCandidates,
  nativeImageCapability,
  nativeImageDelivery,
  nativeImagesForModel,
} from "../src/shared/promptAttachments.js";

describe("nextQueuedPrompt", () => {
  it("releases an idle turn latch and drains its steered prompt immediately", () => {
    const latches = new Set(["session-1"]);
    const isBusy = vi.fn(() => false);

    expect(
      nextQueuedPrompt(
        {
          "session-1": [
            { id: "steer-1", text: "Change direction immediately" },
          ],
        },
        latches,
        isBusy,
      ),
    ).toEqual({
      sessionId: "session-1",
      prompt: { id: "steer-1", text: "Change direction immediately" },
    });
    expect(latches.has("session-1")).toBe(false);
  });

  it("returns native image attachments with the queued prompt", () => {
    const imageAttachments = ["/tmp/robot.png", "/tmp/frog.webp"];
    expect(
      nextQueuedPrompt(
        {
          "session-1": [
            {
              id: "image-1",
              text: "Compare these images",
              imageAttachments,
            },
          ],
        },
        new Set(),
        () => false,
      ),
    ).toEqual({
      sessionId: "session-1",
      prompt: {
        id: "image-1",
        text: "Compare these images",
        imageAttachments,
      },
    });
  });

  it("holds a queued image through a vision-to-blind model switch", () => {
    const sessionId = "session-1";
    const image = "/tmp/robot.png";
    const text = `Describe this\n\n![attachment](${image})`;
    const queues = {
      [sessionId]: [{ id: "image-1", text, imageAttachments: [image] }],
    };
    const modelSwitchesInFlight = new Set([sessionId]);

    expect(
      nextQueuedPrompt(
        queues,
        new Set(),
        () => false,
        modelSwitchesInFlight,
      ),
    ).toBeNull();
    expect(
      nativeImagesForModel(
        [image],
        nativeImageCapability(true, modelSwitchesInFlight.has(sessionId)),
      ),
    ).toEqual([]);

    // Core has now confirmed the blind target. Only then may the queued turn
    // drain, and its transport is path text rather than a native image block.
    modelSwitchesInFlight.delete(sessionId);
    expect(
      nextQueuedPrompt(
        queues,
        new Set(),
        () => false,
        modelSwitchesInFlight,
      ),
    ).toEqual({ sessionId, prompt: queues[sessionId][0] });
    expect(
      nativeImagesForModel(
        [image],
        nativeImageCapability(false, modelSwitchesInFlight.has(sessionId)),
      ),
    ).toEqual([]);
    expect(imagePathFallbackPromptText(text, [image])).toBe(
      `Describe this\n\nAttached file: ${image}`,
    );
  });

  it("drops a native upload when queued-message editing removes its Markdown", () => {
    const image = "/tmp/robot.png";
    const retryItem = {
      kind: "user" as const,
      id: "failed-user",
      text: `Compare this\n\n![attachment](${image})`,
      delivery: "failed" as const,
      clientMessageId: "client-1",
    };
    const item = {
      id: "image-1",
      text: retryItem.text,
      imageAttachments: [image],
      retryItem,
    };
    expect(editQueuedMessage(item, "Compare something else")).toEqual({
      id: "image-1",
      text: "Compare something else",
    });
    expect(editQueuedMessage(item, item.text)).toEqual(item);
  });

  it("rechecks a queued WebP against the provider selected at send time", () => {
    const image = "/tmp/queued.webp";
    const text = `Describe this\n\n![attachment](${image})`;

    expect(nativeImageDelivery(text, [image], true, "openai")).toEqual({
      content: text,
      imageAttachments: [image],
    });
    expect(nativeImageDelivery(text, [image], true, "cerebras")).toEqual({
      content: `Describe this\n\nAttached file: ${image}`,
      imageAttachments: [],
    });
  });

  it("retains candidates so a pending switch or retry can promote them", () => {
    const png = "/tmp/pending.png";
    const webp = "/tmp/retry.webp";
    const candidates = nativeImageCandidates([png, webp, "/tmp/readme.md"]);
    const text = [
      "Inspect both",
      "",
      `![attachment](${png})`,
      "",
      `![attachment](${webp})`,
    ].join("\n");

    expect(candidates).toEqual([png, webp]);
    expect(nativeImageDelivery(text, candidates, null, "cerebras")).toEqual({
      content: `Inspect both\n\nAttached file: ${png}\n\nAttached file: ${webp}`,
      imageAttachments: [],
    });
    expect(nativeImageDelivery(text, candidates, true, "openai")).toEqual({
      content: text,
      imageAttachments: [png, webp],
    });

    const cerebrasFallback = nativeImageDelivery(
      text,
      candidates,
      true,
      "cerebras",
    );
    expect(imageAttachmentPathsFromContent(cerebrasFallback.content)).toEqual([
      png,
      webp,
    ]);
    expect(
      nativeImageDelivery(
        cerebrasFallback.content,
        imageAttachmentPathsFromContent(cerebrasFallback.content),
        true,
        "openai",
      ).imageAttachments,
    ).toEqual([png, webp]);
  });

  it("holds an admission retry behind a provider switch, then promotes it", () => {
    const sessionId = "session-1";
    const image = "/tmp/retry.png";
    const retryItem = {
      kind: "user" as const,
      id: "failed-user",
      text: `Inspect this\n\n![attachment](${image})`,
      delivery: "failed" as const,
      clientMessageId: "client-1",
      failure: "provider unavailable",
    };
    const queues = {
      [sessionId]: [
        {
          id: "queued-retry",
          text: retryItem.text,
          imageAttachments: [image],
          retryItem,
        },
      ],
    };
    const switching = new Set([sessionId]);

    expect(
      nextQueuedPrompt(queues, new Set(), () => false, switching),
    ).toBeNull();
    switching.delete(sessionId);
    const drained = nextQueuedPrompt(
      queues,
      new Set(),
      () => false,
      switching,
    );
    expect(drained?.prompt.retryItem).toBe(retryItem);
    expect(
      nativeImageDelivery(
        drained?.prompt.text ?? "",
        drained?.prompt.imageAttachments ?? [],
        true,
        "openai",
      ).imageAttachments,
    ).toEqual([image]);
  });

  it("keeps a live turn latched and leaves its queued prompt alone", () => {
    const latches = new Set(["session-1"]);

    expect(
      nextQueuedPrompt(
        { "session-1": [{ id: "queued-1", text: "Wait for this turn" }] },
        latches,
        () => true,
      ),
    ).toBeNull();
    expect(latches.has("session-1")).toBe(true);
  });

  it("skips a busy session and selects the first ready session", () => {
    const latches = new Set(["busy-session", "ready-session"]);

    expect(
      nextQueuedPrompt(
        {
          "busy-session": [{ id: "busy-1", text: "Still waiting" }],
          "ready-session": [
            { id: "ready-1", text: "Process this one" },
            { id: "ready-2", text: "Then this one" },
          ],
        },
        latches,
        (sessionId) => sessionId === "busy-session",
      ),
    ).toEqual({
      sessionId: "ready-session",
      prompt: { id: "ready-1", text: "Process this one" },
    });
    expect(latches).toEqual(new Set(["busy-session"]));
  });
});
