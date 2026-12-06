// The room program's side of the wallet's per-run private exchange, against an in-process stand-in socket.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { connectRoomExchange } from "../../../vendor/agenc-wallet/room-exchange.js";
import { earlierAnswers, roomExchange } from "./jobExchange.js";
import { withoutMentions } from "./job.js";

const hash = (x: string | Buffer) => createHash("sha256").update(x).digest("hex");
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const processing = "AgenC job room v1. Model: m from p. Tools: mcp.jobroom.run, system.searchTools, mcp.jobroom.ask_buyer. No network and none of the seller's files.";
const room = "a".repeat(64), salt = "b".repeat(64), body = "secret,rows\n";
const file = { name: "in.csv", bytes: body.length, sha256: hash(body), base64: Buffer.from(body).toString("base64") };
const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", salt, 1, hash(""), [[file.name, file.bytes, file.sha256]], processing]));
const bundle = { files: [file], version: 1, salt, text: "", processing };

/** The wallet's serveRoomExchange, as the room sees it: the token from its owner-only file first, then one answer per call, in order. */
async function standIn(state: { turn: "parked" | "ready"; entries: unknown[] }) {
  const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "rx-"));
  dirs.push(dir);
  const socket = join(dir, "x.sock"), tokenFile = join(dir, "x.key"), token = randomBytes(32).toString("hex");
  writeFileSync(tokenFile, token, { mode: 0o600 });
  const calls: { method: string; params: unknown }[] = [];
  const server = createServer((conn) => {
    let authed = false;
    createInterface({ input: conn }).on("line", (line) => {
      const m = JSON.parse(line);
      if (!authed) { if (m.token !== token) conn.destroy(); authed = true; return; }
      calls.push({ method: m.method, params: m.params });
      const result = m.method === "roomInputs" ? { requirement: { version: 1, required: true, commitment }, room, bundle }
        : m.method === "importInputs" ? m.params.receipt
        : m.method === "returnRoomOutput" ? "agenc.private-output.v1:" + "c".repeat(64)
        : m.method === "roomTurnState" ? state.turn
        : m.method === "status" ? { entries: state.entries, waiting: null }
        : null;
      conn.write(JSON.stringify({ id: m.id, ok: true, result }) + "\n");
    });
  });
  await new Promise<void>((r) => server.listen(socket, r));
  return { address: { socket, tokenFile }, calls, close: () => server.close() };
}

it("opens B's private hooks over the wallet link with the room's own words, and uses it as the conversation", async () => {
  const state = { turn: "ready" as "parked" | "ready", entries: [] as unknown[] };
  const wallet = await standIn(state);
  const link = await connectRoomExchange(wallet.address);
  try {
    const hooks = await roomExchange(link).open(processing);
    // Other words than the bundle committed to: no import at all.
    await expect(roomExchange(link).open(processing.replace("Model: m", "Model: x"))).rejects.toThrow(/processing changed/);
    // The private disk unpacks in the real guest importer, and its receipt goes back through the link.
    const dir = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "rx-disk-"));
    dirs.push(dir);
    writeFileSync(join(dir, "disk"), hooks.privateInput.image);
    mkdirSync(join(dir, "inbox"));
    const line = execFileSync("python3", ["-I", resolve("src/main/market/jobRoom/guest/inbox.py"), join(dir, "disk"), join(dir, "inbox")], { encoding: "utf8" });
    await hooks.privateInput.acknowledge(line.trim());
    expect(wallet.calls.find((c) => c.method === "importInputs")?.params).toEqual({ receipt: hooks.privateInput.expected });
    expect(await hooks.conversation.roomTurnState()).toBe("ready");
    state.turn = "parked";
    expect(await hooks.conversation.roomTurnState()).toBe("parked");
    await hooks.conversation.send({ id: "d".repeat(32), kind: "question", parent: null, body: "Which column?" });
    expect(wallet.calls.at(-1)).toEqual({ method: "send", params: { message: { id: "d".repeat(32), kind: "question", parent: null, body: "Which column?" } } });
    const out = Buffer.from("done\n");
    const exported = `JOBROOM-EXPORT 1\nFILE out.txt ${out.length}\n${out.toString("base64")}\nEND\nDONE\n`;
    expect(await hooks.delivery("Here it is.", exported)).toEqual({ files: [], protectedPointer: "agenc.private-output.v1:" + "c".repeat(64) });
  } finally {
    link.close();
    wallet.close();
  }
});

it("gives a resumed run the buyer's answer from the signed thread", async () => {
  const q = "e".repeat(32);
  const wallet = await standIn({ turn: "ready", entries: [
    { author: "worker", message: { id: q, kind: "question", parent: null, body: "Which column?" } },
    { author: "buyer", message: { id: "f".repeat(32), kind: "reply", parent: q, body: "Use rows, mail me@example.com" } },
    { author: "buyer", message: { id: "1".repeat(32), kind: "progress", parent: null, body: "ignored" } },
  ] });
  const link = await connectRoomExchange(wallet.address);
  try {
    const note = earlierAnswers(await link.status());
    expect(note).toContain("You asked the buyer: Which column?\nThe buyer answered: Use rows, mail me@example.com");
    expect(note).not.toContain("ignored");
    expect(withoutMentions(note)).not.toContain("@");
    expect(earlierAnswers({ entries: [] })).toBe("");
  } finally {
    link.close();
    wallet.close();
  }
});

it("enforces the agreed outputs the wallet puts in the room scope (spec line to export check)", async () => {
  const { checkOutputAgreement, outputAgreementCriterion, outputAgreementFromSpec } = await import("../../../vendor/agenc-wallet/job-exchange.js");
  const { checkRoomOutput } = await import("./jobExchange.js");
  const line = outputAgreementCriterion({ requiredFiles: ["report.csv"], allowTextOnly: false });
  // As earn.ts builds the scope JSON argument, and as main.ts reads it back.
  const scope = JSON.parse(JSON.stringify({ task: "1".repeat(32), receipt: null, outputs: outputAgreementFromSpec({ acceptance: ["Plain criterion", line] }) }));
  const agreement = checkOutputAgreement(scope.outputs);
  expect(checkRoomOutput("JOBROOM-EXPORT 1\nDONE\n", agreement)).toEqual({ ready: false, repairs: ["report.csv: missing promised file"] });
  const csv = Buffer.from("a,b\n1,2\n");
  expect(checkRoomOutput(`JOBROOM-EXPORT 1\nFILE report.csv ${csv.length}\n${csv.toString("base64")}\nEND\nDONE\n`, agreement).ready).toBe(true);
});
