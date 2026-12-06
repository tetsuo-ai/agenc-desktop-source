import { describe, expect, it } from "vitest";

import {
  parsePluginId,
  parsePluginStatusOptions,
  parseSavePluginMcpServerRequest,
} from "./pluginRequests.js";

describe("plugin request validation", () => {
  it("accepts canonical marketplace plugin identifiers", () => {
    expect(parsePluginId("iot-builder@agenc-official")).toBe(
      "iot-builder@agenc-official",
    );
    expect(parsePluginId("@agenc/iot-builder@official")).toBe(
      "@agenc/iot-builder@official",
    );
  });

  it("rejects CLI option injection", () => {
    expect(() => parsePluginId("--help")).toThrow(/Invalid plugin identifier/u);
  });

  it("reads the catalog only when the Plugins page asks for it", () => {
    expect(parsePluginStatusOptions(undefined)).toEqual({});
    expect(parsePluginStatusOptions({ catalog: true })).toEqual({ catalog: true });
    expect(parsePluginStatusOptions({ catalog: false })).toEqual({ catalog: false });
    expect(() => parsePluginStatusOptions({ catalog: "yes" })).toThrow(/Invalid plugin status request/u);
    expect(() => parsePluginStatusOptions({ catalog: true, install: "x" })).toThrow(/Invalid plugin status request/u);
  });

  it("keeps configured secrets opaque in a valid MCP patch", () => {
    const request = parseSavePluginMcpServerRequest({
      revision: "rev-2",
      originalName: "figma",
      name: "figma",
      transport: "http",
      args: [],
      url: "https://mcp.figma.test/events",
      env: [{
        name: "FIGMA_TOKEN",
        configured: true,
        sensitive: true,
      }],
      envPassthrough: [],
    });

    expect(request.env[0]).toEqual({
      name: "FIGMA_TOKEN",
      configured: true,
      sensitive: true,
    });
  });

  it("requires the transport-specific endpoint and unique env names", () => {
    expect(() =>
      parseSavePluginMcpServerRequest({
        name: "local",
        transport: "stdio",
        args: [],
        env: [],
        envPassthrough: [],
      }),
    ).toThrow(/require a command/u);

    expect(() =>
      parseSavePluginMcpServerRequest({
        name: "remote",
        transport: "sse",
        args: [],
        url: "https://example.test/sse",
        env: [
          { name: "TOKEN", configured: false },
          { name: "TOKEN", configured: true },
        ],
        envPassthrough: [],
      }),
    ).toThrow(/must be unique/u);
  });
});
