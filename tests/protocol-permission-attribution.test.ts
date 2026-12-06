import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A forwarded sub-agent approval names the invocation and the sub-agent that
// asked. The vendored schema rejects unknown properties on this notification,
// so its definition and the hand-maintained protocol.ts mirror must both carry
// the fields, and keep them optional so an older Core that omits them still
// validates. The definition is the paired Core schema's, field for field.

const ATTRIBUTION = ["callId", "sourceConversationId", "sourceAgentNickname", "sourceAgentPath"] as const;

function read(path: string): string {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

function interfaceFields(source: string, name: string): Map<string, string> {
  const match = source.match(new RegExp(`export interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`, "u"));
  if (match === null) throw new Error(`protocol.ts has no interface ${name}`);
  const fields = new Map<string, string>();
  for (const line of match[1]!.split("\n")) {
    const field = line.match(/^\s*readonly (\w+)(\??): ([^;]+);/u);
    if (field) fields.set(field[1]!, `${field[2]}${field[3]}`);
  }
  return fields;
}

describe("event.permission_request attribution contract", () => {
  const schema = JSON.parse(read("src/vendor/agenc-sdk/protocol.schema.json")) as {
    definitions: Record<string, { additionalProperties?: boolean; properties: Record<string, unknown>; required: string[] }>;
  };
  const definition = schema.definitions.EventPermissionRequestParams!;
  const protocol = read("src/vendor/agenc-sdk/protocol.ts");

  it("declares every attribution field in the vendored schema as an optional non-empty string", () => {
    expect(definition.additionalProperties).toBe(false);
    for (const field of ATTRIBUTION) {
      expect(definition.properties[field], field).toEqual({ type: "string", minLength: 1 });
      expect(definition.required, field).not.toContain(field);
    }
  });

  it("mirrors the same optional fields in protocol.ts", () => {
    const own = interfaceFields(protocol, "EventPermissionRequestParams");
    for (const field of ATTRIBUTION) expect(own.get(field), field).toBe("?string");
  });

  it("keeps the protocol.ts mirror and the schema definition field for field", () => {
    const fields = new Set([
      ...interfaceFields(protocol, "AgencEventBaseParams").keys(),
      ...interfaceFields(protocol, "EventPermissionRequestParams").keys(),
    ]);
    // Every property the schema accepts is typed in the mirror.
    expect(Object.keys(definition.properties).filter((field) => !fields.has(field))).toEqual([]);
  });
});
