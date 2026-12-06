import { describe, expect, it } from "vitest";
import { requireWhisperChatReady, whisperChatBlockedReason } from "../src/renderer/src/whisperChatReady.js";

describe("Whisper chat readiness", () => {
  it("blocks missing credentials, unknown providers and a placeholder model", () => {
    expect(whisperChatBlockedReason({ provider: "grok", model: "grok-4.6" }, [])).toContain("Sign in");
    expect(whisperChatBlockedReason({ provider: "grok", model: "grok-4.6" }, [{ provider: "grok", usable: false, status: "missing" }])).toContain("Sign in");
    expect(whisperChatBlockedReason({ provider: "ollama", model: "default" }, [{ provider: "ollama", usable: true, status: "usable" }])).not.toBeNull();
  });
  it("checks the selected provider, not a different usable default", () => {
    expect(whisperChatBlockedReason({ provider: "anthropic", model: "claude" }, [{ provider: "grok", usable: true, status: "usable" }])).not.toBeNull();
  });
  it("allows an installed local chat model without an account", async () => {
    await expect(requireWhisperChatReady({ provider: "ollama", model: "qwen3" }, {
      status: async () => [{ provider: "ollama", usable: true, status: "usable" }],
      localModels: async () => ({ ok: true, models: ["qwen3:latest"] }),
    })).resolves.toBeUndefined();
  });
  it("blocks a running local server with no selected model installed", async () => {
    await expect(requireWhisperChatReady({ provider: "ollama", model: "qwen3:8b" }, {
      status: async () => [{ provider: "ollama", usable: true, status: "usable" }],
      localModels: async () => ({ ok: true, models: [] }),
    })).rejects.toThrow("not running or installed");
  });
  it("fails closed when provider status cannot be verified", async () => {
    await expect(requireWhisperChatReady({ provider: "grok", model: "grok-4.6" }, {
      status: async () => { throw new Error("private diagnostic"); },
    })).rejects.toThrow("Could not verify the chat provider");
  });
});
