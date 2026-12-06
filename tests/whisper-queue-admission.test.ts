import { describe, expect, it } from "vitest";
import { WHISPER_PENDING_MESSAGE_LIMIT, whisperQueueAdmission } from "../src/renderer/src/whisperQueueAdmission.js";

describe("Whisper pending-queue admission", () => {
  it("does not cap sequential immediate sends when the committed queue stays empty", () => {
    const counts = new Map<string, number>();
    for (let turn = 0; turn < 12; turn++) {
      // A successful immediate send deliberately does not notify onQueued.
      expect(whisperQueueAdmission(counts, "chat", 0)).not.toBeNull();
      expect(counts.size).toBe(0);
    }
  });

  it("admits five queued transcripts in one tick, then refuses a sixth before React commits", () => {
    const counts = new Map<string, number>();
    for (let pending = 0; pending < WHISPER_PENDING_MESSAGE_LIMIT; pending++) {
      const admission = whisperQueueAdmission(counts, "chat", 0);
      expect(admission).not.toBeNull();
      admission!.onQueued();
      expect(counts.get("chat")).toBe(pending + 1);
    }
    expect(whisperQueueAdmission(counts, "chat", 0)).toBeNull();
    expect(counts.get("chat")).toBe(5);
  });

  it("counts existing typed backlog toward capacity without counting earlier immediate sends", () => {
    const counts = new Map<string, number>();
    for (let sent = 0; sent < 7; sent++) expect(whisperQueueAdmission(counts, "chat", 0)).not.toBeNull();
    const admission = whisperQueueAdmission(counts, "chat", 4);
    expect(admission).not.toBeNull();
    admission!.onQueued();
    expect(counts.get("chat")).toBe(5);
    expect(whisperQueueAdmission(counts, "chat", 4)).toBeNull();
  });

  it("does not consume capacity when normal submission rejects without enqueuing", () => {
    const counts = new Map<string, number>();
    for (let attempt = 0; attempt < 7; attempt++) {
      // Queue-disabled, stale-target and other refused admissions must not notify.
      expect(whisperQueueAdmission(counts, "chat", 4)).not.toBeNull();
    }
    expect(counts.size).toBe(0);
    const accepted = whisperQueueAdmission(counts, "chat", 4)!;
    accepted.onQueued();
    expect(counts.get("chat")).toBe(5);
  });

  it("uses the newly committed queue length after draining or removal", () => {
    let counts = new Map<string, number>([["chat", 5]]);
    expect(whisperQueueAdmission(counts, "chat", 5)).toBeNull();
    // App replaces these counters only when the queued snapshot changes.
    counts = new Map();
    whisperQueueAdmission(counts, "chat", 4)!.onQueued();
    expect(counts.get("chat")).toBe(5);
    expect(whisperQueueAdmission(counts, "chat", 4)).toBeNull();
    counts = new Map();
    for (let sent = 0; sent < 7; sent++) expect(whisperQueueAdmission(counts, "chat", 0)).not.toBeNull();
  });

  it("keeps pending reservations scoped to the exact chat", () => {
    const counts = new Map<string, number>([["first", 5]]);
    expect(whisperQueueAdmission(counts, "first", 0)).toBeNull();
    whisperQueueAdmission(counts, "second", 0)!.onQueued();
    expect(counts).toEqual(new Map([["first", 5], ["second", 1]]));
  });

  it("counts one admission once and refuses a full committed backlog", () => {
    const counts = new Map<string, number>();
    const admission = whisperQueueAdmission(counts, "chat", 0)!;
    admission.onQueued(); admission.onQueued();
    expect(counts.get("chat")).toBe(1);
    expect(whisperQueueAdmission(new Map(), "full-chat", 5)).toBeNull();
    expect(whisperQueueAdmission(new Map(), "full-chat", 10)).toBeNull();
  });
});
