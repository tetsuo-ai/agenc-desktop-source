/**
 * A supplier hire in the job room with a real AgenC Core: the job asks for a
 * supplier, parks, Market's bound room host (a stand-in owner behind the real
 * socket and scoping) funds and delivers it, and the job goes on once in the
 * same Core session and delivers what the supplier's bytes said. The model is
 * a stand-in local server, so no provider key is used.
 *
 *   AGENC_JOB_ROOM_ASSETS=<system files>  AGENC_JOB_ROOM_LIVE_AGENC=<agenc command>
 *   AGENC_JOB_ROOM_LIVE_TMP=<folder, no group-writable ancestor>
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROOM_HOST_SOCKET, scopedChildCall, serveChildRooms, type ChildRoomServer } from "../childRoomHost.js";
import { walletRoomLaunch } from "../roomLaunch.js";
import { monotonicMs } from "./bootClock.js";
import { serveJobKeys, type JobKeysDoor } from "../jobKeys.js";
import { testRoom } from "./testRoom.js";

const room = testRoom();
const agencCommand = process.env.AGENC_JOB_ROOM_LIVE_AGENC;
const live = room.skip === null && agencCommand !== undefined && process.platform === "linux";
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");
const TASK = "1".repeat(32);

type Message = { role?: string; content?: unknown; tool_calls?: { function?: { name?: string; arguments?: string } }[] };
const text = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => String((p as { text?: unknown }).text ?? "")).join("") : "";

/** First turn: load and call request_supplier, then end. Continuation: read /inbox/sample.txt in the room, then answer with it. */
async function scriptedModel() {
  const prompts: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (c: Buffer) => chunks.push(c));
    request.on("end", () => {
      if (request.method === "GET" && /\/models$/.test(request.url ?? "")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "deepseek-flash", object: "model", owned_by: "test" }] }));
        return;
      }
      let body: { stream?: boolean; messages?: Message[]; tools?: { function?: { name?: string } }[] } = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* answered all the same */ }
      const names = (body.tools ?? []).map((t) => t.function?.name ?? "");
      const messages = body.messages ?? [];
      prompts.push(...messages.filter((m) => m.role === "user").map((m) => text(m.content)).filter((t) => !prompts.includes(t)));
      const calls = messages.flatMap((m) => m.tool_calls ?? []);
      const called = (name: string | undefined, args?: string) => name !== undefined && calls.some((c) => c.function?.name === name && (args === undefined || c.function.arguments?.includes(args)));
      const results = messages.filter((m) => m.role === "tool").map((m) => text(m.content));
      const search = names.find((n) => /searchTools$/.test(n));
      const supplierTool = names.find((n) => /request_supplier$/.test(n));
      const roomTool = names.find((n) => /jobroom/i.test(n) && /run$/i.test(n));
      const continuing = messages.some((m) => m.role === "user" && text(m.content).includes("/inbox"));
      const bounded = messages.some(m=>text(m.content).includes("agenc_room set to the tool name"));
      const result = messages.filter(m=>m.role === "user" && text(m.content).startsWith("Job room tool result.")).at(-1);
      const next = bounded ? null : !continuing
        ? (supplierTool && !called(supplierTool) ? { name: supplierTool, arguments: { listing: "L".repeat(43), brief: "Write sample.txt", outputs: ["sample.txt"] } }
          : !supplierTool && search && !called(search, "mcp.jobroom.request_supplier") ? (called(search, "request_supplier") ? { name: search, arguments: { select: "mcp.jobroom.request_supplier" } } : { name: search, arguments: { query: "request_supplier" } })
          : null)
        : (roomTool && !called(roomTool, "/inbox") ? { name: roomTool, arguments: { command: "cat /inbox/sample.txt" } }
          : !roomTool && search && !called(search, "mcp.jobroom.run") ? (called(search, "jobroom\"") ? { name: search, arguments: { select: "mcp.jobroom.run" } } : { name: search, arguments: { query: "jobroom" } })
          : null);
      const message = next
        ? { role: "assistant", content: null, tool_calls: [{ id: `call_${messages.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }] }
        : bounded ? { role: "assistant", content: result ? text(result.content).split("\n")[1] :
            JSON.stringify(continuing ? {agenc_room:"run",arguments:{command:"cat /inbox/sample.txt"}} :
              {agenc_room:"request_supplier",arguments:{listing:"L".repeat(43),brief:"Write sample.txt",outputs:["sample.txt"]}}) }
        : { role: "assistant", content: continuing ? `Supplier said: ${results.at(-1)?.trim() ?? ""}` : "Waiting for the supplier." };
      const usage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
      const finish = next ? "tool_calls" : "stop";
      if (body.stream === true) {
        const chunk = (choice: object, extra: object = {}) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "deepseek-flash", choices: [choice], ...extra })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream" });
        const delta = next ? { role: "assistant", tool_calls: message.tool_calls!.map((c, index) => ({ index, ...c })) } : { role: "assistant", content: message.content };
        response.write(chunk({ index: 0, delta, finish_reason: null }));
        response.write(chunk({ index: 0, delta: {}, finish_reason: finish }, { usage }));
        response.end("data: [DONE]\n\n");
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 0, model: "deepseek-flash", choices: [{ index: 0, message, finish_reason: finish }], usage }));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, prompts, close: () => new Promise<void>((d) => server.close(() => d())) };
}

describe.skipIf(!live)(`a supplier hire resumed in the job room${live ? "" : ` (${room.skip ?? "set AGENC_JOB_ROOM_LIVE_AGENC"})`}`, () => {
  const tag = randomBytes(6).toString("hex");
  const bytes = Buffer.from(`supplier-bytes-${tag}\n`);
  let base: string, home: string, program: string;
  let door: JobKeysDoor | undefined;
  let model: Awaited<ReturnType<typeof scriptedModel>> | undefined;
  let market: ChildRoomServer | undefined;
  const env = (): NodeJS.ProcessEnv => ({ ...process.env, AGENC_HOME: home });

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(process.env.AGENC_JOB_ROOM_LIVE_TMP ?? "/tmp", "agenc-supplier-")));
    chmodSync(base, 0o700);
    home = join(base, "home");
    mkdirSync(home, { mode: 0o700 });
    model = await scriptedModel();
    writeFileSync(join(home, "config.toml"), ["config_version = 2", 'model_provider = "deepseek"', 'model = "deepseek-flash"', "",
      "[providers.deepseek]", `base_url = ${JSON.stringify(model.url)}`, ""].join("\n"));
    door = await serveJobKeys({folder:join(base,"jobs"),
      readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, program, join(base, "jobs")),
      sessionEnv:()=>({DEEPSEEK_API_KEY:"stand-in-room-key", DEEPSEEK_BASE_URL:model!.url}),
      jobModel:()=>({provider:"deepseek",model:"deepseek-flash"})});
    program = join(base, "agenc-job-room.mjs");
    const built = spawnSync(process.execPath, [join(REPO, "scripts", "build-job-room.mjs"), "--arch", room.pin!.arch, "--out", program], { cwd: REPO, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`job room build failed: ${built.stderr}`);
  }, 300_000);
  afterAll(async () => {
    await market?.close();
    if (home !== undefined) spawnSync(agencCommand!, ["daemon", "stop"], { env: env(), encoding: "utf8", timeout: 60_000 });
    await door?.close();
    await model?.close();
    if (base !== undefined && process.env.AGENC_JOB_ROOM_LIVE_KEEP !== "1") rmSync(base, { recursive: true, force: true });
  });

  it("parks on request_supplier, imports the delivery read-only and continues once in the same session", async () => {
    mkdirSync(join(base, "jobs"), { recursive: true, mode: 0o700 });
    // The owner side behind Market's real room host: a funded child that delivers sample.txt a moment after the request.
    let requested = 0, requestedAt = 0, imported = false;
    const view = (grant: { parentTask: string; sellerAgentId: string }) => ({
      parent: { task: grant.parentTask, status: "working" }, sellerAgentId: grant.sellerAgentId, purchaseKey: "key", cutoff: 0,
      phase: imported ? "imported" : requested && Date.now() - requestedAt > 2_000 ? "funded" : "approval",
      child: { task: "child", status: requested && Date.now() - requestedAt > 2_000 ? "delivered" : "waiting" }, importReceipt: imported ? "receipt" : null,
    });
    let liveGrant: { parentTask: string; sellerAgentId: string; claimedAt: string; roomId: string } | null = null;
    const owner = async (method: string, params: Record<string, unknown>) => {
      const grant = (params.grant as typeof liveGrant) ?? liveGrant!;
      if (method === "child.request") { requested++; requestedAt ||= Date.now(); liveGrant = grant; return view(grant); }
      if (method === "child.timeline") { if (!liveGrant) throw Object.assign(new Error("Absent"), { code: "NOT_FOUND" }); return view(liveGrant); }
      if (method === "child.delivery") return { ...grant, childTask: "child", purchaseKey: "key", receipt: "receipt", round: 1, deliveryHash: "d".repeat(64),
        textBytes: 0, files: [{ name: "sample.txt", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }] };
      if (method === "child.part") return { base64: bytes.subarray(params.offset as number).toString("base64"), total: params.part === "text" ? 0 : bytes.length };
      if (method === "child.imported") { imported = true; return { imported: true }; }
      throw new Error("unexpected " + method);
    };
    market = await serveChildRooms({
      readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, program, join(base, "jobs")),
      path: join(base, "jobs", ROOM_HOST_SOCKET),
      readClaim: async (agent, task) => agent === "agent_1" && task === TASK ? { task, agentId: agent, claimedAt: "1700000000", workerRegistration: "W".repeat(43) } : null,
      scoped: (grant) => scopedChildCall(owner as never, grant),
    });
    const scope = { bundleDir: null, pin: null, receipt: join(base, "receipt.json"), hardBudget: true, task: TASK };
    const argv = [program, "job", join(base, "jobs", "agent_1"), agencCommand!, "300", room.assetsDir!, "", "", "28", "boot:" + (monotonicMs() + 300_000), "external", JSON.stringify(scope),
      "Hire a supplier for sample.txt, then report what it says."];
    const child = spawn(process.execPath, argv, { env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (c: Buffer) => (stdout += c.toString("utf8")));
    child.stderr.on("data", (c: Buffer) => (stderr += c.toString("utf8")));
    const code = await new Promise<number | null>((done) => child.on("close", done));
    const said = `exit ${code}\nstdout: ${stdout}\nstderr: ${stderr}\nprompts: ${model!.prompts.map((p) => p.slice(0, 120)).join(" | ")}`;
    expect(stderr, said).not.toMatch(/effect review/);
    expect(code, said).toBe(0);
    expect(requested, said).toBe(1);
    expect(imported, said).toBe(true);
    // The delivery carries what only the read-only supplier file said, read inside the room.
    expect(stdout, said).toContain(`supplier-bytes-${tag}`);
    expect(model!.prompts.filter((p) => p.includes("/inbox")), said).toHaveLength(1);
    // The one continuation is spent durably.
    const records = join(base, "jobs", ".core-records");
    const marks = readdirSync(records).filter((n) => n.startsWith("child-")).flatMap((d) => readdirSync(join(records, d)));
    expect(marks.filter((n) => n.startsWith("resumed-")), said).toHaveLength(1);
    expect(existsSync(scope.receipt), said).toBe(true);
  }, 600_000);
});
