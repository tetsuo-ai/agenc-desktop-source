import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgencClient } from "../src/vendor/agenc-sdk/client.js";
import { ConnectionsBridge, parseTelegramConfig, publicConnectionError } from "../src/main/daemon/connections.js";
import { ConnectionPower } from "../src/main/connectionPower.js";
import { connectionErrorMessage } from "../src/shared/connections.js";

const telegram = { configured: false, enabled: false, state: "unconfigured", ownerUserId: null, ownerChatId: null, workspacePath: null,
  sessionId: null, botUsername: null, error: null, lastUpdateAt: null };
afterEach(() => vi.unstubAllEnvs());
describe("Connections IPC boundary", () => {
  it("validates a Telegram setup before it reaches Core", () => {
    const config = { token: "123456:ABCDEFGHIJKLMNOPQRSTUV", ownerUserId: "42", workspacePath: "/workspace" };
    expect(parseTelegramConfig(config)).toEqual(config);
    expect(() => parseTelegramConfig({ ...config, workspacePath: "../outside" })).toThrow(connectionErrorMessage("TELEGRAM_CONFIG_INVALID")!);
    expect(() => parseTelegramConfig({ ...config, hostSecret: "do-not-echo-fixture-secret" })).toThrow();
    expect(() => parseTelegramConfig({ ...config, ownerChatId: "43" })).toThrow();
  });
  it("uses one dedicated connection and closes late superseded sockets", async () => {
    const request = vi.fn().mockResolvedValue(telegram), close = vi.fn().mockResolvedValue(undefined);
    const callbacks: (() => void)[] = [];
    const connect = vi.fn(async (onDisconnect: () => void) => { callbacks.push(onDisconnect); return { request, close } as unknown as AgencClient; });
    const bridge = new ConnectionsBridge(connect);
    await Promise.all([bridge.telegramStatus(), bridge.telegramStatus()]);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith("telegram.status", {});
    await bridge.disconnect(); await bridge.telegramStatus(); callbacks[0]!(); await bridge.telegramStatus();
    expect(connect).toHaveBeenCalledTimes(2);
    await bridge.disconnect();
  });
  it("strips response fields it does not know", async () => {
    const request = vi.fn().mockResolvedValue({ ...telegram, hostSecret: "fixture-secret" });
    const bridge = new ConnectionsBridge(async () => ({ request, close: async () => {} }) as unknown as AgencClient);
    expect(await bridge.telegramStatus()).toEqual(telegram);
    await bridge.disconnect();
  });
  it("sends no browser pairing request: Core's remote.* methods went with the AgenC sign-in", () => {
    const bridge = new ConnectionsBridge(async () => { throw new Error("not connected"); });
    for (const name of ["capabilities", "status", "start", "stop", "pair", "refresh", "cancel", "approve", "revoke"]) {
      expect((bridge as unknown as Record<string, unknown>)[name], name).toBeUndefined();
    }
  });
  it("keeps credentials out of the log line for unmapped failures", () => {
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
    try {
      for (const error of [
        new Error("https://relay.example/v1/pair?ticket=PRIVATE_FIXTURE_TOKEN#frag"),
        { message: "fetch https://user:PRIVATE_FIXTURE_TOKEN@relay.example/x failed" },
        new Error("upstream said Authorization: Bearer PRIVATE_FIXTURE_TOKEN_0123456789"),
        new Error("API_KEY=PRIVATE_FIXTURE_TOKEN rejected"),
        new Error("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJQUklWQVRFIn0.c2lnbmF0dXJlX3ZhbHVl expired"),
      ]) publicConnectionError(error);
    } finally { spy.mockRestore(); }
    expect(logged).toHaveLength(5);
    for (const line of logged) {
      expect(line).toContain("[connections] unmapped failure:");
      expect(line).not.toContain("PRIVATE_FIXTURE_TOKEN");
      expect(line).not.toContain("eyJzdWIi");
    }
    expect(logged[0]).toContain("https://relay.example/v1/pair?[redacted]");
  });
  it("shows actionable categories without leaking backend diagnostics", () => {
    expect(publicConnectionError({ code: -32601, message: "unknown method secret" }).message).toContain("Update Core");
    expect(publicConnectionError(new Error("https://server/?ticket=secret")).message).not.toContain("secret");
    expect(publicConnectionError(new Error("socket closed")).message).toBe(connectionErrorMessage("disconnected"));
  });
  it.each(["TELEGRAM_TOKEN_INVALID", "TELEGRAM_AGENT_LIMIT", "TELEGRAM_UPGRADE_REQUIRED"])("preserves the recognized %s code through message-only IPC", code => {
    const expected = `${code}: ${connectionErrorMessage(code)}`;
    for (const error of [{ data: { code }, message: "PRIVATE_FIXTURE_TOKEN" }, { code, message: "https://server/?ticket=PRIVATE_FIXTURE_TOKEN" }, new Error(code)]) {
      const sanitized = publicConnectionError(error);
      expect(sanitized.message).toBe(expected);
      expect(sanitized.message).not.toContain("PRIVATE_FIXTURE_TOKEN");
    }
  });
  it.each(["TELEGRAM_PRIVATE_FIXTURE_TOKEN", "TELEGRAM_TOKEN_INVALID PRIVATE_FIXTURE_TOKEN", "REMOTE_BACKEND_UNAVAILABLE", "https://server/?ticket=PRIVATE_FIXTURE_TOKEN"])("does not forward unknown or malformed error codes: %s", code => {
    const error = publicConnectionError({ data: { code }, message: "PRIVATE_BACKEND_DIAGNOSTIC" });
    expect(error.message).toBe(connectionErrorMessage("failed"));
    expect(error.message).not.toContain("PRIVATE");
    expect(error.message).not.toContain("REMOTE_");
    expect(error.message).not.toContain("TELEGRAM_");
  });
  it("has no words left for browser pairing or an AgenC sign-in", () => {
    for (const code of ["REMOTE_LOGIN_REQUIRED", "sign_in_required", "pairing_expired"]) {
      expect(connectionErrorMessage(code)).toBe(connectionErrorMessage("failed"));
    }
  });
});

describe("cross-platform keep awake", () => {
  it.each(["darwin", "linux", "win32"])("is explicit, releases on off/quit, and works through Electron on %s", platform => {
    const active = new Set<number>();
    const power = { start: vi.fn(() => { active.add(1); return 1; }), stop: vi.fn(id => active.delete(id)), isStarted: (id: number) => active.has(id) };
    const controller = new ConnectionPower(power, platform);
    expect(controller.state).toEqual({ keepAwake: false, active: false, supported: true });
    controller.setRemoteEnabled(true); expect(power.start).not.toHaveBeenCalled();
    expect(controller.setPreference(true).active).toBe(true);
    controller.setRemoteEnabled(true); expect(power.start).toHaveBeenCalledTimes(1);
    controller.setRemoteEnabled(false); expect(controller.state.active).toBe(false);
    controller.setRemoteEnabled(true); controller.dispose(); expect(controller.state.active).toBe(false);
    expect(power.start).toHaveBeenCalledWith("prevent-app-suspension");
  });
});
