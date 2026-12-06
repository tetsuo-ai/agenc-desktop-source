import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import type { AgencClient } from "../src/vendor/agenc-sdk/client.js";
import { ConnectionsBridge, publicConnectionError } from "../src/main/daemon/connections.js";
import { parseTelegramAgentCreate, parseTelegramAgentUpdate, parseTelegramAgentId, parseTelegramAgentConfirm, telegramPairUrl } from "../src/main/daemon/telegramAgents.js";
import { connectionErrorMessage } from "../src/shared/connections.js";

const token = "123:abcdefghijklmnop";
const create = { name: "Code assistant", token, workspacePath: tmpdir(), provider: "deepseek", model: "deepseek-flash", instructions: "Review code.\nAsk before editing." };
const agent = { agentId: "agent-1", name: "Code assistant", instructions: "Review code.", workspacePath: tmpdir(), username: "fixture_bot", ownerUserId: "123", ownerUsername: "owner", enabled: false, state: "stopped", sessionId: null, error: null, lastUpdateAt: null, pairing: null };
const pair = { agentId: "agent-1", challengeId: "challenge-1", url: "https://t.me/fixture_bot?start=abcdefghijklmnop", qrDataUrl: "data:image/png;base64,YQ==", expiresAt: "2026-09-06T22:00:00.000Z" };
function fixture() {
  const request = vi.fn().mockResolvedValue(agent), close = vi.fn(async () => {});
  const connect = vi.fn(async () => ({ request, close }) as unknown as AgencClient);
  return { request, close, connect, bridge: new ConnectionsBridge(connect) };
}

describe("Telegram agents IPC contract", () => {
  it("validates create/update while allowing multiline role instructions", () => {
    expect(parseTelegramAgentCreate(create)).toEqual(create);
    expect(() => parseTelegramAgentCreate({ ...create, provider: "private\nvalue" })).toThrow();
    expect(() => parseTelegramAgentCreate({ ...create, model: "" })).toThrow();
    expect(parseTelegramAgentUpdate({ agentId: "agent-1", instructions: "" })).toEqual({ agentId: "agent-1", instructions: "" });
    expect(() => parseTelegramAgentCreate({ ...create, name: "  " })).toThrow();
    expect(() => parseTelegramAgentCreate({ ...create, workspacePath: "../elsewhere" })).toThrow();
    expect(() => parseTelegramAgentCreate({ ...create, instructions: "bad\u0000text" })).toThrow();
    expect(() => parseTelegramAgentUpdate({ agentId: "agent-1" })).toThrow();
    expect(() => parseTelegramAgentUpdate({ agentId: "agent-1", name: "a".repeat(101) })).toThrow();
  });
  it.each(["ownerUserId", "allowApprovals", "permissionMode", "enabled", "envOverrides", "env", "command", "credentials"])("rejects authority injection through %s without echoing secrets", key => {
    expect(() => parseTelegramAgentCreate({ ...create, [key]: "private-fixture-value" })).toThrow("Check the Telegram token");
    try { parseTelegramAgentCreate({ ...create, [key]: "private-fixture-value" }); } catch (error) { expect(String(error)).not.toContain("private-fixture-value"); }
  });
  it("requires an explicit agent identity and exact confirmation challenge", () => {
    expect(() => parseTelegramAgentId({ agentId: "../other" })).toThrow();
    expect(() => parseTelegramAgentId({ agentId: "agent-1", all: true })).toThrow();
    expect(() => parseTelegramAgentConfirm({ agentId: "agent-1" })).toThrow();
    expect(parseTelegramAgentConfirm({ agentId: "agent-1", challengeId: "challenge-1" })).toEqual({ agentId: "agent-1", challengeId: "challenge-1" });
  });
  it.each([
    "javascript:alert(1)", "http://t.me/fixture_bot?start=abcdefghijklmnop", "https://evil.test/fixture_bot?start=abcdefghijklmnop",
    "https://t.me@evil.test/fixture_bot?start=abcdefghijklmnop", "https://user:secret@t.me/fixture_bot?start=abcdefghijklmnop",
    "https://t.me/fixture_bot?start=short", "https://t.me/fixture_bot?start=abcdefghijklmnop&token=secret",
    "https://t.me/fixture_bot?start=abcdefghijklmnop&start=qrstuvwxyzabcdef", "https://t.me/fixture_bot?start=123:abcdefghijklmnop",
  ])("refuses unsafe/non-pairing QR URL %s", url => { expect(telegramPairUrl.safeParse(url).success).toBe(false); });
  it("strips unknown secrets from status and validates inert pairing PNGs", async () => {
    const f = fixture();
    f.request.mockResolvedValue({ agents: [{ ...agent, token, secret: "fixture-secret" }] });
    expect(await f.bridge.telegramAgentsList()).toEqual({ agents: [agent] });
    f.request.mockResolvedValue(pair);
    expect(await f.bridge.telegramAgentsPairBegin({ agentId: "agent-1" })).toEqual(pair);
    expect(f.request).toHaveBeenLastCalledWith("telegram.agents.pair.begin", { agentId: "agent-1" });
    f.request.mockResolvedValue({ ...pair, qrDataUrl: "data:image/svg+xml,<svg onload='alert(1)'/>" });
    await expect(f.bridge.telegramAgentsPairBegin({ agentId: "agent-1" })).rejects.toThrow("could not be completed");
    f.request.mockResolvedValue({ agents: [{ ...agent, error: token }] });
    await expect(f.bridge.telegramAgentsList()).rejects.toThrow("could not be completed");
  });
  it("uses independent short-lived mutation sockets while sharing the status connection", async () => {
    const f = fixture();
    f.request.mockResolvedValue({ agents: [agent] });
    await f.bridge.telegramAgentsList(); await f.bridge.telegramAgentsList();
    expect(f.connect).toHaveBeenCalledTimes(1);
    f.request.mockResolvedValue(agent);
    await f.bridge.telegramAgentsStart({ agentId: "agent-1" }, {}, "deepseek");
    await f.bridge.telegramAgentsStop({ agentId: "agent-1" });
    expect(f.connect).toHaveBeenCalledTimes(3); expect(f.close).toHaveBeenCalledTimes(2);
    expect(f.request).toHaveBeenLastCalledWith("telegram.agents.stop", { agentId: "agent-1" });
    await f.bridge.disconnect(); expect(f.close).toHaveBeenCalledTimes(3);
  });
  it("closes a mutation socket and presents an upgrade message for an old Core", async () => {
    const f = fixture(); f.request.mockRejectedValue({ code: -32601, message: "unknown method private-fixture-value" });
    await expect(f.bridge.telegramAgentsCreate(create)).rejects.toThrow("Update Core");
    expect(f.close).toHaveBeenCalledOnce();
    f.request.mockResolvedValue({ available: true, contractVersion: 1, ownerOnly: true, privateChatOnly: true, nativeCredentialStorage: true, approvals: "host-only", commands: ["new", "status", "cancel"] });
    await expect(f.bridge.telegramCapabilities()).rejects.toThrow("Update Core");
  });
  it("never exposes service-token terminology as a product bot label", () => {
    for (const code of ["TELEGRAM_CONFIG_INVALID", "TELEGRAM_NOT_CONFIGURED", "TELEGRAM_TOKEN_MISSING", "TELEGRAM_CORE_UNAVAILABLE", "TELEGRAM_CONNECT_FAILED", "TELEGRAM_POLL_FAILED", "TELEGRAM_STATE_STORAGE_FAILED"]) expect(connectionErrorMessage(code)).not.toMatch(/\bbots?\b/iu);
  });
  it("preserves only recognized error codes across Electron's message-only IPC boundary", () => {
    const error = publicConnectionError({ data: { code: "TELEGRAM_TOKEN_INVALID" }, message: token });
    expect(error.message).toBe(`TELEGRAM_TOKEN_INVALID: ${connectionErrorMessage("TELEGRAM_TOKEN_INVALID")}`);
    expect(error.message).not.toContain(token);
    expect(publicConnectionError({ data: { code: "TELEGRAM_PRIVATE_SECRET" }, message: token }).message).not.toContain("PRIVATE_SECRET");
    expect(publicConnectionError({ code: -32601 }).message).toContain("TELEGRAM_UPGRADE_REQUIRED");
  });
});
