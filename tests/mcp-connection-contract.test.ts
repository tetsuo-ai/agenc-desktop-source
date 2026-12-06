import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ shell: {} }));
import { parseMcpCapabilities } from "../src/main/mcpCapabilities.js";
import { buildPluginStatus } from "../src/main/pluginInventory.js";
import { parseMcpName, parseMcpOperationName, parseSavePluginMcpServerRequest } from "../src/main/pluginRequests.js";
import { pluginUiSnapshotFrom } from "../src/renderer/src/components/plugins/pluginUiTypes.js";
import { createPluginBridgeFields, pluginMcpAuthenticate, pluginMcpCancelAuthentication, pluginMcpLogout, pluginMcpSave, pluginMcpSetEnabled } from "../src/main/daemon/plugins.js";
import type { runAgencCli } from "../src/main/daemon/cli.js";

const capabilities = { inventory: true, upsert: true, setEnabled: true, authenticate: true, logout: true, oauth: true };
const document = { schemaVersion: 1, capabilities };
const request = { name: "fixture", transport: "http" as const, url: "https://example.invalid/mcp", args: [], env: [], envPassthrough: [] };

describe("explicit MCP capabilities", () => {
  it("preserves scoped plugin identities without allowing them as custom server names", () => {
    expect(parseMcpOperationName("plugin:figma:figma")).toBe("plugin:figma:figma");
    expect(() => parseMcpName("plugin:figma:figma")).toThrow();
    for (const name of ["--help", "plugin:figma:figma\n", "__proto__", "plugin:a:../../b"]) {
      expect(() => parseMcpOperationName(name)).toThrow();
    }
  });
  it.each([undefined, {}, { capabilities }, { schemaVersion: 2, capabilities }, { schemaVersion: 1, capabilities: { authenticate: "true" } }])("fails closed for an unversioned or malformed capability document", (value) => {
    expect(Object.values(parseMcpCapabilities(value)).some(Boolean)).toBe(false);
  });
  it("does not infer mutation or OAuth support from a readable inventory", () => {
    const result = buildPluginStatus({ mcp: { servers: [{ name: "anonymous", transport: "http", state: "connected" }] } });
    expect(result.capabilities.structuredMcp).toBe(true);
    expect(result.capabilities.mcp?.authenticate).toBe(false);
    expect(result.mcpServers[0]?.authenticated).toBe(false);
    expect(pluginUiSnapshotFrom(result).mcps[0]?.editable).toBe(false);
  });
  it("keeps authentication independent from plugin configuration editability", () => {
    const result = buildPluginStatus({ mcpCapabilities: document, mcp: { servers: [{ name: "design", pluginId: "figma", transport: "http", url: "https://example.invalid/mcp", editable: false, authenticationSupported: true, needsAuthentication: true, oauth: { clientId: "public-client", scopes: ["read"] } }] } });
    const row = pluginUiSnapshotFrom(result).mcps[0];
    expect(row).toMatchObject({ editable: false, authenticationSupported: true, needsAuth: true, oauth: { clientId: "public-client", scopes: ["read"] } });
    expect(result.capabilities.mcp).toEqual(capabilities);
  });
  it("does not forward credential fields from OAuth inventory into the renderer", () => {
    const result = buildPluginStatus({ mcp: { servers: [{ name: "fixture", transport: "http", oauth: { clientSecret: "fixture-secret", access_token: "fixture-token" } }] } });
    expect(result.mcpServers[0]?.oauth).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("fixture-secret");
  });
});

describe("public OAuth configuration", () => {
  it.each([{}, { clientId: "public-client", scopes: ["read"], callbackPort: 3118 }, null])("accepts explicit public configuration and disabling", (oauth) => {
    expect(parseSavePluginMcpServerRequest({ ...request, oauth }).oauth).toEqual(oauth);
  });
  it.each([{ clientSecret: "fixture" }, { access_token: "fixture" }, { scopes: ["read write"] }, { callbackPort: 80 }, { authServerMetadataUrl: "file:///tmp/metadata" }, { authServerMetadataUrl: "https://user:pass@example.invalid/metadata" }])("rejects secrets and invalid OAuth configuration", (oauth) => {
    expect(() => parseSavePluginMcpServerRequest({ ...request, oauth })).toThrow();
  });
  it("rejects OAuth on stdio and preserves omitted auth", () => {
    expect(() => parseSavePluginMcpServerRequest({ ...request, transport: "stdio", command: "fixture", oauth: {} })).toThrow();
    expect(parseSavePluginMcpServerRequest(request)).not.toHaveProperty("oauth");
  });
});

function bridgeWith(result = JSON.stringify({ schemaVersion: 1, name: "fixture", authenticated: true })) {
  const runner = vi.fn<typeof runAgencCli>(async (args) => args[1] === "capabilities" ? JSON.stringify(document) : result);
  return { bridge: createPluginBridgeFields(runner), runner };
}

describe("MCP connection bridge", () => {
  it("checks capability before forwarding a lossless OAuth patch via stdin", async () => {
    const { bridge, runner } = bridgeWith();
    const patch = { ...request, revision: "fixture-revision", oauth: { clientId: "public-client", scopes: ["read"] } };
    await pluginMcpSave(bridge, patch);
    expect(runner.mock.calls[0]?.[0]).toEqual(["mcp", "capabilities", "--json"]);
    expect(runner.mock.calls[1]).toEqual([["mcp", "upsert", "--json"], { stdin: JSON.stringify(patch) + "\n" }]);
  });
  it("never calls unsupported mutations", async () => {
    const runner = vi.fn<typeof runAgencCli>(async () => "{}");
    const bridge = createPluginBridgeFields(runner);
    await expect(pluginMcpAuthenticate(bridge, "fixture")).rejects.toThrow("Update AgenC Core");
    await expect(pluginMcpSave(bridge, request)).rejects.toThrow("Update AgenC Core");
    await expect(pluginMcpSetEnabled(bridge, "fixture", true)).rejects.toThrow("Update AgenC Core");
    await expect(pluginMcpLogout(bridge, "fixture")).rejects.toThrow("Update AgenC Core");
    expect(runner.mock.calls.every(([args]) => args[1] === "capabilities")).toBe(true);
  });
  it("requires Core's exact confirmation and gives authentication a bounded lifetime", async () => {
    const { bridge, runner } = bridgeWith();
    await pluginMcpAuthenticate(bridge, "fixture");
    expect(runner.mock.calls[1]?.[0]).toEqual(["mcp", "authenticate", "fixture", "--json"]);
    expect(runner.mock.calls[1]?.[1]).toMatchObject({ timeoutMs: 300000, structuredJsonError: true });
    expect(bridge.mcpAuthRuns.size).toBe(0);
  });
  it.each(["{}", "null", "fixture-private-invalid-json", '{"schemaVersion":1,"name":"other","authenticated":true}', '{"schemaVersion":1,"name":"fixture","authenticated":false}'])("rejects an unconfirmed connection", async (response) => {
    const { bridge } = bridgeWith(response);
    await expect(pluginMcpAuthenticate(bridge, "fixture")).rejects.toThrow("did not confirm");
  });
  it("cancels the exact pending connection and prevents parallel browser flows", async () => {
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const runner = vi.fn<typeof runAgencCli>(async (args, options) => {
      if (args[1] === "capabilities") return JSON.stringify(document);
      started();
      return new Promise<string>((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(Error("terminated")), { once: true }));
    });
    const bridge = createPluginBridgeFields(runner);
    const login = pluginMcpAuthenticate(bridge, "fixture");
    const cancelled = expect(login).rejects.toThrow("Connection cancelled.");
    await ready;
    await expect(pluginMcpAuthenticate(bridge, "other")).rejects.toThrow("Finish or cancel");
    pluginMcpCancelAuthentication(bridge, "other");
    expect(bridge.mcpAuthRuns.get("fixture")?.signal.aborted).toBe(false);
    pluginMcpCancelAuthentication(bridge, "fixture");
    await cancelled;
    expect(bridge.mcpAuthRuns.size).toBe(0);
    expect(runner).toHaveBeenCalledTimes(2);
  });
  it("disconnects only the requested server", async () => {
    const { bridge, runner } = bridgeWith(JSON.stringify({ schemaVersion: 1, name: "fixture", authenticated: false }));
    await pluginMcpLogout(bridge, "fixture");
    expect(runner.mock.calls[1]?.[0]).toEqual(["mcp", "logout", "fixture", "--json"]);
  });
  it.each(["{}", "fixture-private-invalid-json", '{"schemaVersion":1,"name":"other","authenticated":false}', '{"schemaVersion":1,"name":"fixture","authenticated":true}'])("rejects an unconfirmed disconnection", async (response) => {
    const { bridge } = bridgeWith(response);
    await expect(pluginMcpLogout(bridge, "fixture")).rejects.toThrow("Core did not confirm the MCP disconnection.");
  });
});
