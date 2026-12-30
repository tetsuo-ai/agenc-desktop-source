import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  DAEMON_METHOD,
  NON_PUBLIC_DAEMON_METHOD,
} from "../src/main/daemon-methods.js";
import {
  GENERATED_DAEMON_METHODS,
  GENERATED_DAEMON_NOTIFICATION_METHODS,
  GENERATED_DAEMON_PROTOCOL_VERSION,
} from "../src/vendor/agenc-sdk/protocol.contract.generated.js";
import {
  AGENC_SDK_DAEMON_METHODS,
  AGENC_SDK_DAEMON_NOTIFICATION_METHODS,
  AGENC_SDK_DAEMON_PROTOCOL_VERSION,
} from "../src/vendor/agenc-sdk/protocol.js";
import {
  GENERATED_CONTRACT_PATH,
  loadContractInputs,
  renderProtocolContract,
} from "../scripts/generate-protocol-contract.mjs";
import { WHISPER_LANGUAGES, WHISPER_MAX_AUDIO_BYTES, WHISPER_MAX_PROMPT_CHARS } from "../src/shared/whisper.js";

/**
 * The vendored SDK mirror (protocol.ts) is maintained by hand. The generated
 * contract comes from the vendored copy of core's protocol schema at the
 * commit pinned in packaging/protocol-pin.json. When the two disagree, core
 * moved and the mirror did not (or the other way round); the failure below
 * names exactly what moved.
 */

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const generatedMethods = new Set<string>(GENERATED_DAEMON_METHODS);
const generatedNotifications = new Set<string>(
  GENERATED_DAEMON_NOTIFICATION_METHODS,
);

function sortedUnique(names: readonly string[]): string[] {
  return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** What the mirror lacks (missing) and what it carries that core dropped (stale). */
function driftBetween(mirror: readonly string[], generated: ReadonlySet<string>) {
  const mirrorSet = new Set(mirror);
  return {
    missing: [...generated].filter((name) => !mirrorSet.has(name)).sort(),
    stale: mirror.filter((name) => !generated.has(name)).sort(),
  };
}

function readSource(relativePath: string): string {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), "utf8");
}

describe("daemon protocol contract drift", () => {
  it("pins the bounded Whisper extension without exposing it as a public method", () => {
    const { schema } = loadContractInputs(projectRoot);
    const methods = ["audio.whisper.status", "audio.whisper.install", "audio.whisper.transcribe"];
    expect(schema["x-agenc-whisper-internal-methods"]).toEqual(methods);
    expect(methods.filter(method => generatedMethods.has(method))).toEqual([]);
    const definitions = schema.definitions;
    expect(definitions.WhisperLanguage.enum).toEqual([...WHISPER_LANGUAGES]);
    expect(definitions.WhisperModel.enum).toEqual(["base", "small"]);
    expect(definitions.WhisperTranscribeParams.additionalProperties).toBe(false);
    expect(definitions.WhisperTranscribeParams.properties.prompt.maxLength).toBe(WHISPER_MAX_PROMPT_CHARS);
    expect(definitions.WhisperTranscribeParams.properties.audio.properties.data.maxLength)
      .toBe(Math.ceil(WHISPER_MAX_AUDIO_BYTES / 3) * 4);
    expect(definitions.WhisperInternalRequest.oneOf.map((entry: { $ref: string }) =>
      definitions[entry.$ref.split("/").at(-1)!].properties.method.const)).toEqual(methods);
    const runtimePin = JSON.parse(readSource("packaging/private-core-source.json"));
    expect(loadContractInputs(projectRoot).pin.coreSourceCommit).toBe(runtimePin.sourceCommit);
  });

  it("keeps the generated contract in step with the vendored schema and pin", () => {
    const inputs = loadContractInputs(projectRoot);
    expect(
      readSource(GENERATED_CONTRACT_PATH),
      "protocol.contract.generated.ts is stale; run npm run generate:protocol-contract",
    ).toBe(renderProtocolContract(inputs));
  });

  it("pins the protocol version the generated contract carries", () => {
    const { pin } = loadContractInputs(projectRoot);
    expect(
      pin.protocolVersion,
      "packaging/protocol-pin.json protocolVersion disagrees with the generated contract",
    ).toBe(GENERATED_DAEMON_PROTOCOL_VERSION);
  });
  it("identifies the generated routine type mirror by its canonical source digest", () => {
    const { pin } = loadContractInputs(projectRoot);
    const mirror = readSource("src/vendor/agenc-sdk/routines.generated.ts");
    const canonical = mirror.replace(/^\/\*\*[\s\S]*?\*\/\n/u, "").replace('"./protocol.js"', '"../app-server/protocol/index.js"');
    const digest = createHash("sha256").update(canonical).digest("hex");
    expect(mirror.match(/source snapshot SHA-256: ([a-f0-9]{64})/u)?.[1]).toBe(digest);
    if (pin.sourceSnapshot) {
      expect(digest).toBe(pin.sourceSnapshot.routinesSourceSha256);
      expect(readSource(GENERATED_CONTRACT_PATH)).toContain("uncommitted local working-tree snapshot");
    } else {
      expect(readSource(GENERATED_CONTRACT_PATH)).toContain(pin.coreSourceCommit);
    }
  });

  it("mirrors the pinned protocol version", () => {
    expect(
      AGENC_SDK_DAEMON_PROTOCOL_VERSION,
      `protocol.ts pins ${AGENC_SDK_DAEMON_PROTOCOL_VERSION} but the pinned core schema is ${GENERATED_DAEMON_PROTOCOL_VERSION}`,
    ).toBe(GENERATED_DAEMON_PROTOCOL_VERSION);
  });

  it("vendors the private Desktop attachment fields from the paired Core schema", () => {
    const { schema } = loadContractInputs(projectRoot);
    const config = schema.definitions.SessionMcpServerConfig;
    expect(config.additionalProperties).toBe(false);
    expect(config.properties).toMatchObject({
      headers: { type: "object", additionalProperties: { type: "string" } },
      localOnly: { type: "boolean" },
      desktopAuthority: {
        type: "object", additionalProperties: false,
        properties: { id: { type: "string" }, signature: { type: "string" } },
        required: ["id", "signature"],
      },
    });
    expect(schema.definitions.SessionMcpAddServerParams.properties.replace).toEqual({ type: "boolean" });
  });

  it("mirrors the request method registry", () => {
    expect(AGENC_SDK_DAEMON_METHODS.length).toBe(
      new Set(AGENC_SDK_DAEMON_METHODS).size,
    );
    const drift = driftBetween(AGENC_SDK_DAEMON_METHODS, generatedMethods);
    expect(
      drift,
      `AGENC_SDK_DAEMON_METHODS drifted from the pinned schema; missing ${JSON.stringify(drift.missing)}, stale ${JSON.stringify(drift.stale)}`,
    ).toEqual({ missing: [], stale: [] });
    expect(sortedUnique(AGENC_SDK_DAEMON_METHODS)).toEqual([
      ...GENERATED_DAEMON_METHODS,
    ]);
  });

  it("mirrors the notification registry", () => {
    expect(AGENC_SDK_DAEMON_NOTIFICATION_METHODS.length).toBe(
      new Set(AGENC_SDK_DAEMON_NOTIFICATION_METHODS).size,
    );
    const drift = driftBetween(
      AGENC_SDK_DAEMON_NOTIFICATION_METHODS,
      generatedNotifications,
    );
    expect(
      drift,
      `AGENC_SDK_DAEMON_NOTIFICATION_METHODS drifted from the pinned schema; missing ${JSON.stringify(drift.missing)}, stale ${JSON.stringify(drift.stale)}`,
    ).toEqual({ missing: [], stale: [] });
    expect(sortedUnique(AGENC_SDK_DAEMON_NOTIFICATION_METHODS)).toEqual([
      ...GENERATED_DAEMON_NOTIFICATION_METHODS,
    ]);
  });
});

describe("daemon bridge method surface", () => {
  /** Dotted or slashed literals in the bridge sources that are not JSON-RPC method names. */
  const NON_METHOD_LITERALS = new Set([
    "SKILL.md", // skill manifest file name
    "config.toml", // runtime config file under AGENC_HOME
    "providers.agenc.default_model", // canonical config key, not a daemon RPC
    "chats.db", // Desktop without a window, local chat index
    "daemon.methods", // negotiated Core capabilities
    "auth.json", // runtime auth file under AGENC_HOME
    "github.com", // gh CLI --hostname argument
    "tool.use", // permission mark on a tool request, not an RPC
    "agent.resume", // mark in the metadata of a chat that was opened again, not an RPC
    "routine.updated.v1", // initialize notification capability, not an RPC
    "approvals.pending.list.v1", // initialize capability: this app lists pending approvals
    "routine.permissionModes.v2", // initialize routine contract capability, not an RPC
    "routine.operator.v1", // initialize Routines screen role capability, not an RPC
    "routine.sessionAuthority.v1", // server capability: Core answers a chat's routine write during its turn
    "approvals.cross_provider_spawn.v1", // initialize capability, not an RPC; Core protocol/index.ts
  ]);

  /** Every quoted "segment.segment" or "segment/segment" literal, outside comments. */
  function methodShapedLiterals(source: string): string[] {
    const withoutComments = source
      .replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "")
      .replace(/^[ \t]*\/\/.*$/gm, "");
    const literal =
      /(["'])([A-Za-z_][A-Za-z0-9_]*(?:[./][A-Za-z_][A-Za-z0-9_]*)+)\1/g;
    const found: string[] = [];
    for (const match of withoutComments.matchAll(literal)) {
      found.push(match[2]!);
    }
    return sortedUnique(found);
  }

  /** The bridge and the modules its CLI, auth and plugin methods live in. */
  const BRIDGE_SOURCES = [
    "src/main/daemon.ts",
    "src/main/web/core.ts",
    "src/main/daemon/cli.ts",
    "src/main/daemon/plugins.ts",
    "src/main/daemon/routines.ts",
  ];
  const bridgeSource = BRIDGE_SOURCES.map(readSource).join("\n");

  it("only sends method names the pinned schema lists", () => {
    const unknown = methodShapedLiterals(bridgeSource).filter(
      (name) => !NON_METHOD_LITERALS.has(name) && !generatedMethods.has(name) && !generatedNotifications.has(name),
    );
    expect(
      unknown,
      `the bridge sources spell method names the pinned schema does not list: ${JSON.stringify(unknown)}; route them through src/main/daemon-methods.ts`,
    ).toEqual([]);
  });

  it("keeps DAEMON_METHOD inside the public registry and in use", () => {
    const values = Object.values(DAEMON_METHOD);
    expect(values.length).toBe(new Set(values).size);
    expect(values.filter((name) => !generatedMethods.has(name))).toEqual([]);
    const unused = Object.keys(DAEMON_METHOD).filter(
      (key) => !bridgeSource.includes(`DAEMON_METHOD.${key}`),
    );
    expect(unused, `DAEMON_METHOD entries the bridge sources never send: ${JSON.stringify(unused)}`).toEqual([]);
  });

  it("keeps NON_PUBLIC_DAEMON_METHOD outside the public registry and in use", () => {
    const values = Object.values(NON_PUBLIC_DAEMON_METHOD);
    expect(values.length).toBe(new Set(values).size);
    const published = values.filter((name) => generatedMethods.has(name));
    expect(
      published,
      `core now publishes ${JSON.stringify(published)}; move them to DAEMON_METHOD`,
    ).toEqual([]);
    const unused = Object.keys(NON_PUBLIC_DAEMON_METHOD).filter(
      (key) => !bridgeSource.includes(`NON_PUBLIC_DAEMON_METHOD.${key}`),
    );
    expect(unused, `NON_PUBLIC_DAEMON_METHOD entries the bridge sources never send: ${JSON.stringify(unused)}`).toEqual([]);
  });
});
