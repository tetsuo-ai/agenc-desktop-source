import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { NON_PUBLIC_DAEMON_METHOD } from "../src/main/daemon-methods.js";
import {
  AGENC_SDK_DAEMON_METHODS,
  type AudioTranscribeParams,
  type AudioTranscribeResult,
} from "../src/vendor/agenc-sdk/protocol.js";

const params = {
  audio: {
    data: "YXVkaW8=",
    mimeType: "audio/webm",
    fileName: "voice-1.webm",
  },
  preferredProvider: "openai",
} satisfies AudioTranscribeParams;

const result = {
  text: "audio",
  model: "gpt-4o-transcribe",
  provider: "openai",
} satisfies AudioTranscribeResult;

describe("audio transcription bridge", () => {
  it("types the desktop-only daemon RPC outside the pinned public schema", () => {
    expect(NON_PUBLIC_DAEMON_METHOD.audioTranscribe).toBe("audio.transcribe");
    expect(AGENC_SDK_DAEMON_METHODS).not.toContain("audio.transcribe");
    expect(params.audio.fileName).toBe("voice-1.webm");
    expect(params.preferredProvider).toBe("openai");
    expect(result.provider).toBe("openai");
  });

  it("keeps credentials in main/Core and validates the local path", () => {
    const daemon = readFileSync(
      new URL("../src/main/daemon.ts", import.meta.url),
      "utf8",
    );
    const ipc = readFileSync(
      new URL("../src/main/ipc.ts", import.meta.url),
      "utf8",
    );
    const preload = readFileSync(
      new URL("../src/preload/index.ts", import.meta.url),
      "utf8",
    );

    const audioMethod = daemon.slice(
      daemon.indexOf("async transcribeAudio("),
      daemon.indexOf("/*", daemon.indexOf("async transcribeAudio(")),
    );
    expect(audioMethod).toContain("NON_PUBLIC_DAEMON_METHOD.audioTranscribe");
    expect(audioMethod).toContain('clientName: "agenc-desktop-audio"');
    expect(audioMethod).toContain("await client.close()");
    expect(audioMethod).not.toContain("#requireClient");
    expect(ipc).toContain("pathIsInside(canonicalDir, canonicalPath)");
    expect(ipc).toContain("readApprovedAudioFile(");
    expect(preload).toContain("transcribeRecording:");
    expect(preload).not.toContain("OPENAI_API_KEY");
  });
});
