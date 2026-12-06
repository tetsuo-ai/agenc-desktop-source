#!/usr/bin/env node
/**
 * Generate src/vendor/agenc-sdk/protocol.contract.generated.ts from the
 * vendored daemon protocol schema.
 *
 * Inputs, both checked in so generation is offline and deterministic:
 *
 * - src/vendor/agenc-sdk/protocol.schema.json: a verbatim copy of core's
 *   runtime/src/app-server/protocol/schema.json at the pinned commit. It
 *   carries the request method names (x-agenc-methods) and the notification
 *   names (x-agenc-notifications). Each list is cross-checked against the
 *   *Request and *Notification definitions the schema itself lists under
 *   AgenCDaemonRequest.oneOf and AgenCDaemonNotification.oneOf.
 *
 * - packaging/protocol-pin.json: the pinned core commit and the protocol
 *   version. The schema has no version value (DaemonProtocolInfo.version is
 *   only a type), so the version is taken from AGENC_DAEMON_PROTOCOL_VERSION
 *   in core's runtime/src/app-server/protocol/index.ts at the same commit and
 *   recorded in the pin when the schema is vendored.
 *
 * Moving the pin to a new core commit <sha>, from a core checkout <core>:
 *
 *   git -C <core> show <sha>:runtime/src/app-server/protocol/schema.json \
 *     > src/vendor/agenc-sdk/protocol.schema.json
 *   git -C <core> show <sha>:runtime/src/app-server/protocol/index.ts \
 *     | grep AGENC_DAEMON_PROTOCOL_VERSION
 *   edit packaging/protocol-pin.json (coreSourceCommit, protocolVersion)
 *   npm run generate:protocol-contract
 *
 * tests/protocol-contract-drift.test.ts fails when the generated file is
 * stale, when the hand-maintained mirror in protocol.ts disagrees with it, or
 * when src/main/daemon.ts sends a method the pinned schema does not list.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROTOCOL_SCHEMA_ID = "urn:agenc:app-server:protocol";
export const CORE_SCHEMA_PATH = "runtime/src/app-server/protocol/schema.json";
export const VENDORED_SCHEMA_PATH = "src/vendor/agenc-sdk/protocol.schema.json";
export const PROTOCOL_PIN_PATH = "packaging/protocol-pin.json";
export const GENERATED_CONTRACT_PATH =
  "src/vendor/agenc-sdk/protocol.contract.generated.ts";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readJson(path, label) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new Error(`${label} is not readable JSON: ${path}`, { cause: error });
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object: ${path}`);
  }
  return value;
}

/** Byte-order sort so the output does not depend on the host locale. */
function sortedUnique(names) {
  return [...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function assertNameList(list, label) {
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error(`schema ${label} must be a non-empty array`);
  }
  for (const name of list) {
    if (typeof name !== "string" || name.length === 0) {
      throw new Error(`schema ${label} contains a non-string entry`);
    }
  }
  if (new Set(list).size !== list.length) {
    throw new Error(`schema ${label} contains duplicates`);
  }
}

/**
 * Read the `method.const` of every definition referenced by a oneOf, so the
 * x-agenc name lists can be checked against the envelopes the schema defines.
 */
function methodConstsFromOneOf(schema, definitionName) {
  const union = schema.definitions?.[definitionName];
  if (!Array.isArray(union?.oneOf)) {
    throw new Error(`schema definitions.${definitionName}.oneOf is missing`);
  }
  return union.oneOf.map((entry) => {
    const ref = typeof entry?.$ref === "string" ? entry.$ref : "";
    const name = ref.startsWith("#/definitions/")
      ? ref.slice("#/definitions/".length)
      : undefined;
    const method = name
      ? schema.definitions[name]?.properties?.method?.const
      : undefined;
    if (typeof method !== "string") {
      throw new Error(
        `schema definitions.${definitionName}.oneOf entry ${ref || "?"} has no method.const`,
      );
    }
    return method;
  });
}

function assertSameSet(actual, expected, label) {
  const missing = expected.filter((name) => !actual.includes(name));
  const extra = actual.filter((name) => !expected.includes(name));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `schema ${label} disagrees with its envelope definitions` +
        ` (missing: ${JSON.stringify(missing)}, extra: ${JSON.stringify(extra)})`,
    );
  }
}

export function validatePin(pin) {
  if (!/^[0-9a-f]{40}$/.test(pin.coreSourceCommit ?? "")) {
    throw new Error("protocol pin coreSourceCommit must be a 40-hex commit");
  }
  if (!/^\d+\.\d+\.\d+$/.test(pin.protocolVersion ?? "")) {
    throw new Error("protocol pin protocolVersion must be MAJOR.MINOR.PATCH");
  }
  if (pin.schemaPath !== CORE_SCHEMA_PATH) {
    throw new Error(`protocol pin schemaPath must be ${CORE_SCHEMA_PATH}`);
  }
  if (pin.sourceSnapshot !== undefined) {
    if (pin.sourceSnapshot.kind !== "local-working-tree" ||
      ["protocolSourceSha256", "schemaSha256", "routinesSourceSha256"].some(key => !/^[0-9a-f]{64}$/.test(pin.sourceSnapshot[key] ?? ""))) {
      throw new Error("protocol pin sourceSnapshot must identify a local source snapshot with SHA-256 digests");
    }
  }
  return pin;
}

/** Method and notification names the schema declares, sorted. */
export function contractFromSchema(schema) {
  if (schema.$id !== PROTOCOL_SCHEMA_ID) {
    throw new Error(`schema $id must be ${PROTOCOL_SCHEMA_ID}`);
  }
  const methods = schema["x-agenc-methods"];
  const notifications = schema["x-agenc-notifications"];
  assertNameList(methods, "x-agenc-methods");
  assertNameList(notifications, "x-agenc-notifications");
  assertSameSet(
    methods,
    methodConstsFromOneOf(schema, "AgenCDaemonRequest"),
    "x-agenc-methods",
  );
  assertSameSet(
    notifications,
    methodConstsFromOneOf(schema, "AgenCDaemonNotification"),
    "x-agenc-notifications",
  );
  const overlap = methods.filter((name) => notifications.includes(name));
  if (overlap.length > 0) {
    throw new Error(
      `schema lists ${JSON.stringify(overlap)} as both method and notification`,
    );
  }
  return {
    methods: sortedUnique(methods),
    notifications: sortedUnique(notifications),
  };
}

export function loadContractInputs(root = projectRoot) {
  const inputs = {
    schema: readJson(join(root, VENDORED_SCHEMA_PATH), "vendored protocol schema"),
    pin: validatePin(readJson(join(root, PROTOCOL_PIN_PATH), "protocol pin")),
  };
  if (inputs.pin.sourceSnapshot !== undefined) {
    const digest = createHash("sha256").update(readFileSync(join(root, VENDORED_SCHEMA_PATH))).digest("hex");
    if (digest !== inputs.pin.sourceSnapshot.schemaSha256) throw new Error("vendored protocol schema differs from the pinned local source snapshot");
  }
  return inputs;
}

function renderNameList(name, doc, names) {
  const body = names.map((entry) => `  ${JSON.stringify(entry)},`).join("\n");
  return `/** ${doc} */\nexport const ${name} = [\n${body}\n] as const;\n`;
}

export function renderProtocolContract({ schema, pin }) {
  validatePin(pin);
  const { methods, notifications } = contractFromSchema(schema);
  return [
    "/**",
    " * Generated daemon protocol contract. Do not edit.",
    " *",
    ` * Source: ${VENDORED_SCHEMA_PATH}, a verbatim copy of core's`,
    ...(pin.sourceSnapshot === undefined
      ? [` * ${CORE_SCHEMA_PATH} at commit ${pin.coreSourceCommit}.`]
      : [` * ${CORE_SCHEMA_PATH} from an uncommitted local working-tree snapshot.`,
        ` * Base commit: ${pin.coreSourceCommit}; additions are not claimed to exist in that commit.`,
        ` * Schema SHA-256: ${pin.sourceSnapshot.schemaSha256}.`]),
    ` * The version comes from ${PROTOCOL_PIN_PATH} because the schema carries`,
    " * no version value; see scripts/generate-protocol-contract.mjs.",
    " *",
    " * Regenerate with `npm run generate:protocol-contract`.",
    " */",
    "",
    `export const GENERATED_DAEMON_PROTOCOL_VERSION = ${JSON.stringify(pin.protocolVersion)} as const;`,
    "",
    renderNameList(
      "GENERATED_DAEMON_METHODS",
      "Request method names from x-agenc-methods, sorted.",
      methods,
    ),
    "export type GeneratedDaemonMethod = (typeof GENERATED_DAEMON_METHODS)[number];",
    "",
    renderNameList(
      "GENERATED_DAEMON_NOTIFICATION_METHODS",
      "Notification names from x-agenc-notifications, sorted.",
      notifications,
    ),
    "export type GeneratedDaemonNotificationMethod =",
    "  (typeof GENERATED_DAEMON_NOTIFICATION_METHODS)[number];",
    "",
  ].join("\n");
}

function main() {
  const inputs = loadContractInputs(projectRoot);
  const output = renderProtocolContract(inputs);
  const target = join(projectRoot, GENERATED_CONTRACT_PATH);
  writeFileSync(target, output);
  const { methods, notifications } = contractFromSchema(inputs.schema);
  console.log(
    `wrote ${relative(projectRoot, target)}: protocol ${inputs.pin.protocolVersion},` +
      ` ${methods.length} methods, ${notifications.length} notifications`,
  );
}

if (
  typeof process.argv[1] === "string" &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main();
}
