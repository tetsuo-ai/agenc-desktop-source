import { describe, expect, it } from "vitest";

import { mcpEnvironmentRowsToPatch, parseMcpEnvironmentPatch } from "./PluginMcpEditor.js";

describe("parseMcpEnvironmentPatch", () => {
  it("preserves unchanged redacted secrets and deletes removed entries", () => {
    expect(
      parseMcpEnvironmentPatch("API_KEY=\nREGION=eu", [
        { name: "API_KEY", configured: true, sensitive: true },
        { name: "OLD_TOKEN", configured: true, sensitive: true },
      ]),
    ).toEqual([
      { name: "API_KEY", configured: true, sensitive: true },
      { name: "REGION", configured: true, value: "eu" },
      { name: "OLD_TOKEN", configured: false, sensitive: true },
    ]);
  });

  it("keeps literal whitespace and equals signs in values", () => {
    expect(parseMcpEnvironmentPatch("  TOKEN=  a=b  \nREGION=eu  ", [])).toEqual([
      { name: "TOKEN", configured: true, value: "  a=b  " },
      { name: "REGION", configured: true, value: "eu  " },
    ]);
  });
});

describe("mcpEnvironmentRowsToPatch", () => {
  const existing = [
    { name: "API_TOKEN", configured: true, sensitive: true },
    { name: "REGION", configured: true, value: "eu" },
  ];

  it("preserves a masked secret without sending an empty replacement", () => {
    expect(mcpEnvironmentRowsToPatch([
      { name: "API_TOKEN", originalName: "API_TOKEN", value: "" },
      { name: "REGION", originalName: "REGION", value: "eu" },
    ], existing)).toEqual(existing);
  });

  it("keeps replacement values exactly and emits tombstones for removed rows", () => {
    expect(mcpEnvironmentRowsToPatch([
      { name: "API_TOKEN", originalName: "API_TOKEN", value: "  literal=secret  ", valueEdited: true },
    ], existing)).toEqual([
      { name: "API_TOKEN", configured: true, sensitive: true, value: "  literal=secret  " },
      { name: "REGION", configured: false },
    ]);
  });

  it("ignores the new empty row while preserving intentional empty values", () => {
    expect(mcpEnvironmentRowsToPatch([
      { name: "", value: "" },
      { name: "EMPTY", value: "" },
      { name: "REGION", originalName: "REGION", value: "", valueEdited: true },
    ], [existing[1]!])).toEqual([
      { name: "EMPTY", configured: true, value: "" },
      { name: "REGION", configured: true, value: "" },
    ]);
  });

  it("rejects invalid names, duplicate entries and renaming a masked secret without replacement", () => {
    expect(() => mcpEnvironmentRowsToPatch([{ name: "", value: "data" }], [])).toThrow("valid environment variable name");
    expect(() => mcpEnvironmentRowsToPatch([{ name: "BAD=NAME", value: "data" }], [])).toThrow("valid environment variable name");
    expect(() => mcpEnvironmentRowsToPatch([{ name: "A", value: "1" }, { name: "A", value: "2" }], [])).toThrow("listed twice");
    expect(() => mcpEnvironmentRowsToPatch([{ name: "NEW_TOKEN", originalName: "API_TOKEN", value: "" }], existing)).toThrow("renamed secret");
  });

  it("retains sensitivity when explicitly replacing and renaming a saved secret", () => {
    expect(mcpEnvironmentRowsToPatch([
      { name: "NEW_TOKEN", originalName: "API_TOKEN", value: " replacement ", valueEdited: true },
    ], [existing[0]!])).toEqual([
      { name: "NEW_TOKEN", configured: true, sensitive: true, value: " replacement " },
      { name: "API_TOKEN", configured: false, sensitive: true },
    ]);
  });

  it("preserves untouched unconfigured entries instead of creating empty values", () => {
    const optional = [{ name: "OPTIONAL", configured: false, sensitive: true }];
    expect(mcpEnvironmentRowsToPatch([
      { name: "OPTIONAL", originalName: "OPTIONAL", value: "" },
    ], optional)).toEqual(optional);
    expect(mcpEnvironmentRowsToPatch([
      { name: "OPTIONAL", originalName: "OPTIONAL", value: "", valueEdited: true },
    ], optional)).toEqual([{ name: "OPTIONAL", configured: true, sensitive: true, value: "" }]);
  });
});
