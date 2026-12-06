import { describe, expect, it } from "vitest";
import { copyComposerDraft, type ComposerDraft } from "../src/renderer/src/components/Composer.js";
import { formatComposerContent, voiceNotesReadyForSend } from "../src/renderer/src/audioNotes.js";
import { nativeImageCandidates, nativeImageSourceBytes } from "../src/shared/promptAttachments.js";

describe("composer draft transfer", () => {
  it("preserves exact unsent input and attachment send payloads across an owned copy", () => {
    const draft: ComposerDraft = {
      text: "  Unsent @plugin notes\n\nKeep this whitespace.  ",
      attachments: ["/tmp/screenshot.png", "/tmp/spec.md", "/tmp/recordings/voice-1.webm"],
      attachmentSizes: { "/tmp/screenshot.png": 1024, "/tmp/spec.md": 42, "/tmp/recordings/voice-1.webm": 100 },
      voiceNotes: {
        "/tmp/recordings/voice-1.webm": {
          path: "/tmp/recordings/voice-1.webm", mimeType: "audio/webm", durationMs: 7000,
          status: "ready", transcript: "Retain my voice transcript.", provider: "local", model: "tiny.en",
        },
      },
    };
    const transferred = copyComposerDraft(copyComposerDraft(draft));
    const content = (value: ComposerDraft): string => formatComposerContent({
      text: value.text, attachments: value.attachments, voiceNotes: value.voiceNotes ?? {},
      isImage: path => nativeImageCandidates(value.attachments).includes(path),
    });
    expect(transferred).toEqual(draft);
    expect(transferred.text).toBe(draft.text);
    expect(voiceNotesReadyForSend(transferred.attachments, transferred.voiceNotes ?? {})).toBe(true);
    expect(content(transferred)).toBe(content(draft));
    expect(content(transferred)).toContain("Retain my voice transcript.");
    expect(nativeImageSourceBytes(nativeImageCandidates(transferred.attachments), transferred.attachmentSizes ?? {})).toBe(1024);
  });

  it("isolates the source, handoff and receiving attachment metadata", () => {
    const draft = {
      text: "not sent", attachments: ["/tmp/voice.wav"], attachmentSizes: { "/tmp/voice.wav": 50 },
      voiceNotes: { "/tmp/voice.wav": { path: "/tmp/voice.wav", mimeType: "audio/wav", durationMs: 0, status: "transcribing" as const } },
    };
    const handedOff = copyComposerDraft(draft);
    const received = copyComposerDraft(handedOff);
    draft.attachments.push("/tmp/other.txt");
    draft.attachmentSizes["/tmp/voice.wav"] = 999;
    draft.voiceNotes["/tmp/voice.wav"].durationMs = 9000;
    expect(received).toEqual(handedOff);
    expect(received.attachments).toEqual(["/tmp/voice.wav"]);
    expect(received.attachmentSizes?.["/tmp/voice.wav"]).toBe(50);
    expect(received.voiceNotes?.["/tmp/voice.wav"].durationMs).toBe(0);
    expect(received.attachments).not.toBe(handedOff.attachments);
    expect(received.attachmentSizes).not.toBe(handedOff.attachmentSizes);
    expect(received.voiceNotes?.["/tmp/voice.wav"]).not.toBe(handedOff.voiceNotes?.["/tmp/voice.wav"]);
  });

  it("accepts an empty draft with no attachment metadata", () => {
    expect(copyComposerDraft({ text: "", attachments: [] })).toEqual({ text: "", attachments: [] });
  });

  it.each([false, true])("preserves draft readiness %s across the handoff", (ready) => {
    expect(copyComposerDraft(copyComposerDraft({ text: "unsent", attachments: [], ready })).ready).toBe(ready);
  });
});
