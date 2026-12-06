import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { doorsFile, doorsText } from "./doors.js";
import { jobTools, roomProcessingFor } from "./job.js";
import { createPrivateJobRoomHooks } from "./jobExchange.js";
import { ASK_BUYER_TOOL, parseProcessing, processingFile, processingJson } from "./processing.js";
import { prepareExchangeRoom } from "./roomHooks.js";

const hash = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

it("names the exact model and the actual tool list the private session boots with", async () => {
  const base = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "processing-"));
  dirs.push(base);
  const room = join(base, "agent_1");
  expect(await roomProcessingFor(room)).toBeNull();
  writeFileSync(processingFile(room), processingJson({ provider: "xai", model: "grok-4.7" }));
  const text = (await roomProcessingFor(room))!;
  expect(text).toContain("Model: grok-4.7 from xai.");
  expect(text).toContain(`Tools: ${[...jobTools({ pictures: 0, search: false }), ASK_BUYER_TOOL].join(", ")}.`);
  // Opening the search door changes the tools, so the words change too.
  writeFileSync(doorsFile(room), doorsText({ pictures: 0, search: true }));
  const withSearch = (await roomProcessingFor(room))!;
  expect(withSearch).not.toBe(text);
  expect(withSearch).toContain("WebSearch");
  expect(parseProcessing('{"version":1,"provider":"xai","model":"grok 4.7"}')).toBeNull();
  expect(parseProcessing('{"version":1,"provider":"xai","model":"m","tools":[]}')).toBeNull();
});

it("imports only a bundle approved for the room's own words", async () => {
  const room = "c".repeat(64), salt = "a".repeat(64), body = "rows";
  const file = { name: "in.csv", bytes: body.length, sha256: hash(body), base64: Buffer.from(body).toString("base64") };
  const approved = "AgenC job room v1. Model: m from p. Tools: mcp.jobroom.run. No network and none of the seller's files.";
  const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", salt, 1, hash(""), [[file.name, file.bytes, file.sha256]], approved]));
  const exchange = (processing: string) => createPrivateJobRoomHooks({
    roomInputs: async () => ({ requirement: { version: 1 as const, required: true as const, commitment }, room, bundle: { files: [file], version: 1, salt, text: "", processing: approved } }),
    importInputs: async () => ({ commitment, version: 1, manifest: commitment, room }),
    returnRoomOutput: async () => "x",
  }, room, processing);
  await expect(exchange(approved)).resolves.toHaveProperty("privateInput");
  await expect(exchange(approved.replace("Model: m", "Model: other"))).rejects.toThrow(/processing changed/);
  // The room hands its own words to the exchange: the caller cannot pick them.
  let given = "";
  await prepareExchangeRoom({ open: async (p) => { given = p; return {}; } }, {} as never, approved).catch(() => {});
  expect(given).toBe(approved);
});
