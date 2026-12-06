import { mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  MAX_RECORDING_BYTES,
  audioMimeTypeForPath,
  ensurePrivateRecordingDirectory,
  fileIdentity,
  normalizeRecordingMimeType,
  pathIsInside,
  readApprovedAudioFile,
  readBoundedAudioBytes,
  recordingExtensionForMime,
  recordingMimeTypeForPath,
  writePrivateRecording,
} from "../src/main/audio-recording.js";

describe("audio recording persistence", () => {
  it.each([
    ["audio/webm;codecs=opus", "audio/webm", "webm"],
    ["audio/ogg; codecs=opus", "audio/ogg", "ogg"],
    ["audio/mp4", "audio/mp4", "m4a"],
  ] as const)("maps %s to a matching safe extension", (input, mime, extension) => {
    expect(normalizeRecordingMimeType(input)).toBe(mime);
    expect(recordingExtensionForMime(input)).toBe(extension);
  });

  it("rejects an unrecognized MediaRecorder container", () => {
    expect(() => recordingExtensionForMime("audio/x-custom")).toThrow(
      "Unsupported recording format",
    );
  });

  it("derives the transcription MIME from the persisted extension", () => {
    expect(recordingMimeTypeForPath("/profile/recordings/voice-1.webm")).toBe(
      "audio/webm",
    );
    expect(recordingMimeTypeForPath("/profile/recordings/voice-2.m4a")).toBe(
      "audio/mp4",
    );
    expect(audioMimeTypeForPath("/picked/interview.mp3")).toBe("audio/mpeg");
    expect(audioMimeTypeForPath("/picked/interview.wav")).toBe("audio/wav");
    expect(audioMimeTypeForPath("/picked/interview.oga")).toBe("audio/ogg");
    expect(audioMimeTypeForPath("/picked/interview.opus")).toBe("audio/opus");
    expect(audioMimeTypeForPath("/picked/interview.flac")).toBe("audio/flac");
  });

  it("accepts only children of the recordings directory", () => {
    const root = "/profile/recordings";
    expect(pathIsInside(root, "/profile/recordings/voice-1.webm")).toBe(true);
    expect(pathIsInside(root, root)).toBe(false);
    expect(pathIsInside(root, "/profile/recordings-escape/voice.webm")).toBe(
      false,
    );
    expect(pathIsInside(root, "/profile/elsewhere/voice.webm")).toBe(false);
  });

  it("stays below Core's JSON frame after base64 expansion", () => {
    expect(MAX_RECORDING_BYTES).toBe(10 * 1024 * 1024);
    expect(Math.ceil((MAX_RECORDING_BYTES * 4) / 3)).toBeLessThan(16 * 1024 * 1024);
  });

  it.runIf(process.platform !== "win32")(
    "repairs directory mode and writes private voice files",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "agenc-audio-mode-"));
      const directory = join(root, "recordings");
      const path = join(directory, "voice-1.webm");
      try {
        await mkdir(directory, { mode: 0o755 });
        await ensurePrivateRecordingDirectory(directory);
        await writePrivateRecording(path, new Uint8Array([1, 2, 3]));
        expect((await stat(directory)).mode & 0o777).toBe(0o700);
        expect((await stat(path)).mode & 0o777).toBe(0o600);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it.runIf(process.platform !== "win32")(
    "rejects a selected file replaced after approval",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "agenc-audio-swap-"));
      const path = join(root, "selected.mp3");
      try {
        await writeFile(path, "approved bytes");
        const approved = fileIdentity(await stat(path));
        await rename(path, join(root, "original.mp3"));
        await writeFile(path, "replacement bytes");
        await expect(readApprovedAudioFile(path, approved)).rejects.toThrow(
          "changed before transcription",
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("keeps an approved audio file open until its bounded read completes", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-audio-read-"));
    const path = join(root, "voice.webm");
    const expected = new Uint8Array([1, 2, 3, 4, 5, 6]);
    try {
      await writeFile(path, expected);
      const actual = await readApprovedAudioFile(path);
      expect([...actual]).toEqual([...expected]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("bounds reads when a selected file grows after fstat", async () => {
    const initialSize = 4;
    const grownContents = new Uint8Array(32).fill(7);
    let requestedBytes = 0;

    await expect(
      readBoundedAudioBytes(async (buffer, offset, length, position) => {
        requestedBytes += length;
        const available = grownContents.byteLength - position;
        const bytesRead = Math.min(length, Math.max(0, available));
        buffer.set(
          grownContents.subarray(position, position + bytesRead),
          offset,
        );
        return bytesRead;
      }, initialSize),
    ).rejects.toThrow("changed while it was being read");

    expect(requestedBytes).toBe(initialSize + 1);
  });
});
