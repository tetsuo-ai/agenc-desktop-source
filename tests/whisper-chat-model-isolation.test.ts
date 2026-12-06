import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveActiveSessionModel } from "../src/renderer/src/activeSessionModel.js";
import { defaultSessionCreationModels } from "../src/renderer/src/defaultSessionModel.js";
import { loadSessionMeta } from "../src/renderer/src/sessionMeta.js";
import { loadSettings } from "../src/renderer/src/settings.js";

beforeEach(() => { vi.resetModules(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Whisper preferences remain independent of the chat model", () => {
  it.each([
    { mode: "native", saved: false },
    { mode: "native", saved: true },
    { mode: "preview", saved: false },
    { mode: "preview", saved: true },
  ])("preserves chat identity in $mode mode with saved defaults: $saved", async ({ mode, saved }) => {
    const chat = Object.freeze({ provider: "grok", model: "grok-4.6" });
    const session = Object.freeze({ ...chat, sessionId: "existing-chat" });
    const snapshot = Object.freeze({
      defaultProvider: chat.provider,
      defaultModel: chat.model,
      providers: Object.freeze([{ name: chat.provider, defaultModel: chat.model }]),
      sessions: Object.freeze([session]),
    });
    const savedSession = { [session.sessionId]: { ...chat, title: "Existing conversation", pinned: true } };
    const values = new Map<string, string>([
      ["agenc-desktop:session-meta", JSON.stringify(savedSession)],
      ["agenc-desktop:app-theme", "dark"],
    ]);
    if (saved) {
      values.set("agenc-desktop:last-provider", chat.provider);
      values.set("agenc-desktop:default-model", chat.model);
    }
    const initialStorage = new Map(values);
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
      removeItem: vi.fn((key: string) => { values.delete(key); }),
      clear: vi.fn(() => { values.clear(); }),
    };
    const chatApis = {
      setDefaultModel: vi.fn(),
      setSessionModel: vi.fn(),
      configSet: vi.fn(),
      reloadDaemon: vi.fn(),
      createSession: vi.fn(),
      prompt: vi.fn(),
    };
    const whisperApis = { status: vi.fn(), install: vi.fn(), transcribe: vi.fn(), cancel: vi.fn() };
    vi.stubGlobal("window", {
      location: { search: mode === "preview" ? "?whisperPreview=1" : "" },
      localStorage: storage,
      agenc: {
        platform: "darwin",
        ...chatApis,
        whisper: whisperApis,
        getState: vi.fn(async () => snapshot),
        providerStatus: vi.fn(async () => [{ provider: "grok", usable: false }]),
      },
    });

    const settingsBefore = loadSettings();
    const creationBefore = defaultSessionCreationModels(settingsBefore, snapshot);
    const activeBefore = resolveActiveSessionModel({
      session, stored: loadSessionMeta()[session.sessionId], defaults: creationBefore.displayed,
    });
    expect(creationBefore).toEqual({
      requested: saved ? chat : { provider: "", model: "" },
      displayed: chat,
    });
    expect(activeBefore).toEqual(chat);

    const { updateWhisperConfig } = await import("../src/renderer/src/whisperMode.js");
    updateWhisperConfig({ model: "small" });
    updateWhisperConfig({ language: "de", task: "translate", compute: "cpu", prompt: "AgenC", silenceDelay: 2000, sensitivity: "high" });
    updateWhisperConfig({ waveStyle: "prism" });

    const whisperKey = mode === "preview"
      ? "agenc-desktop:whisper-preview-config:v1" : "agenc-desktop:whisper-config:v1";
    expect(storage.setItem.mock.calls).toEqual([
      [whisperKey, JSON.stringify({ model: "small", language: "en", task: "transcribe", compute: "auto", prompt: "", silenceDelay: 1200, sensitivity: "normal", intensity: "balanced", pauseOnSilence: true, waveStyle: "aurora", showPanel: true })],
      [whisperKey, JSON.stringify({ model: "small", language: "de", task: "translate", compute: "cpu", prompt: "AgenC", silenceDelay: 2000, sensitivity: "high", intensity: "balanced", pauseOnSilence: true, waveStyle: "aurora", showPanel: true })],
      [whisperKey, JSON.stringify({ model: "small", language: "de", task: "translate", compute: "cpu", prompt: "AgenC", silenceDelay: 2000, sensitivity: "high", intensity: "balanced", pauseOnSilence: true, waveStyle: "prism", showPanel: true })],
    ]);
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(storage.clear).not.toHaveBeenCalled();
    expect(new Map([...values].filter(([key]) => key !== whisperKey))).toEqual(initialStorage);

    const settingsAfter = loadSettings();
    expect(settingsAfter).toEqual(settingsBefore);
    expect(defaultSessionCreationModels(settingsAfter, snapshot)).toEqual(creationBefore);
    expect(loadSessionMeta()).toEqual(savedSession);
    expect(resolveActiveSessionModel({
      session, stored: loadSessionMeta()[session.sessionId], defaults: creationBefore.displayed,
    })).toEqual(activeBefore);
    expect(snapshot.defaultProvider).toBe(chat.provider);
    expect(snapshot.defaultModel).toBe(chat.model);
    expect(snapshot.sessions).toEqual([session]);
    for (const api of Object.values(chatApis)) expect(api).not.toHaveBeenCalled();
    for (const api of Object.values(whisperApis)) expect(api).not.toHaveBeenCalled();
  });
});
