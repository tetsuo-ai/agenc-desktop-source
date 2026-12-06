/**
 * A paid listing hire through the job room with a real AgenC Core, started
 * the way the wallet starts one: the built job room program with the hire's
 * scope (a usage receipt and `hardBudget`) and its reserved cents as pay.
 * The model is a stand-in local server that asks for the room's tool once and
 * then reports what the room printed, so no provider key is used.
 *
 *   AGENC_JOB_ROOM_ASSETS=<system files>      (scripts/build-job-room-image.sh)
 *   AGENC_JOB_ROOM_LIVE_AGENC=<agenc command>
 *   AGENC_JOB_ROOM_LIVE_TMP=<folder>          (optional: where the test's Core home goes, default /tmp)
 *   AGENC_JOB_ROOM_LIVE_HOME_DIR=<folder>     (optional: HOME for the job program and Core's daemon)
 *
 * Core looks for a project marker from the job's folder up to HOME. On a
 * computer with a stray `/tmp/.git` it takes /tmp as every job's project, and
 * the job is refused before it starts. `AGENC_JOB_ROOM_LIVE_HOME_DIR=/tmp`
 * stops that walk at /tmp.
 *
 * Core reserves the model cost. The job program handles local tool actions.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { walletRoomLaunch } from "../roomLaunch.js";
import { monotonicMs } from "./bootClock.js";
import { serveJobKeys, type JobKeysDoor } from "../jobKeys.js";
import { testRoom } from "./testRoom.js";

const room = testRoom();
const agencCommand = process.env.AGENC_JOB_ROOM_LIVE_AGENC;
const live = room.skip === null && agencCommand !== undefined && process.platform === "linux";
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");

interface ScriptedModel {
  readonly url: string;
  readonly toolNames: string[];
  readonly toolResults: string[];
  close(): Promise<void>;
}

/** A local chat server: first it calls the room's tool with `command`, then it answers with what came back. */
async function scriptedModel(command: string): Promise<ScriptedModel> {
  const toolNames: string[] = [];
  const toolResults: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "GET" && /\/models$/.test(request.url ?? "")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "deepseek-flash", object: "model", owned_by: "test" }] }));
        return;
      }
      if (request.method !== "POST" || !/\/chat\/completions$/.test(request.url ?? "")) {
        response.writeHead(404).end();
        return;
      }
      type Message = { role?: string; content?: unknown };
      let body: { stream?: boolean; messages?: Message[]; tools?: { function?: { name?: string } }[] } = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body;
        if (process.env.AGENC_JOB_ROOM_LIVE_DUMP) writeFileSync(`${process.env.AGENC_JOB_ROOM_LIVE_DUMP}.${Date.now()}.json`, JSON.stringify(body, null, 1));
      } catch {
        // Answered all the same.
      }
      const names = (body.tools ?? []).map((tool) => tool.function?.name ?? "");
      toolNames.push(...names.filter((name) => !toolNames.includes(name)));
      const roomTool = names.find((name) => /jobroom/i.test(name) && /run$/i.test(name));
      const searchTool = names.find((name) => /searchTools$/.test(name));
      const text = (content: unknown): string =>
        typeof content === "string" ? content : Array.isArray(content) ? content.map((part) => String((part as { text?: unknown }).text ?? "")).join("") : "";
      const messages = body.messages ?? [];
      const bounded=messages.some(m=>text(m.content).includes("agenc_room set to the tool name"));
      const hostReply=messages.filter(m=>text(m.content).includes("Job room tool result.")).at(-1);
      const calls = messages.flatMap((message) => (message as { tool_calls?: { function?: { name?: string; arguments?: string } }[] }).tool_calls ?? []);
      const called = (name: string | undefined, args?: string): boolean => name !== undefined &&
        calls.some((call) => call.function?.name === name && (args === undefined || call.function.arguments?.includes(args)));
      const results = messages.filter((message) => message.role === "tool").map((message) => text(message.content));
      toolResults.splice(0, toolResults.length, ...results,...(hostReply ? [text(hostReply.content)] : []));
      const usage = { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 };
      // As the job's prompt asks: find and load the room's tool with Core's tool search, then run the command once, then answer.
      const next = bounded ? null : roomTool !== undefined && !called(roomTool) ? { name: roomTool, arguments: { command } }
        : roomTool === undefined && searchTool !== undefined && !called(searchTool, "jobroom") ? { name: searchTool, arguments: { query: "jobroom" } }
        : roomTool === undefined && searchTool !== undefined && !called(searchTool, "mcp.jobroom.run") ? { name: searchTool, arguments: { select: "mcp.jobroom.run" } }
        : null;
      const callTool = next !== null;
      const message = next !== null
        ? { role: "assistant", content: null, tool_calls: [{ id: `call_${messages.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } }] }
        : { role: "assistant", content: bounded ? (hostReply ? text(hostReply.content).split("\n")[1] : JSON.stringify({agenc_room:"run",arguments:{command}})) : called(roomTool) ? `Room said: ${results.at(-1)?.trim() ?? ""}` : "No room tool was offered." };
      const finish = callTool ? "tool_calls" : "stop";
      if (body.stream === true) {
        const chunk = (choice: object, extra: object = {}): string =>
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "deepseek-flash", choices: [choice], ...extra })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const delta = callTool
          ? { role: "assistant", tool_calls: message.tool_calls!.map((call, index) => ({ index, ...call })) }
          : { role: "assistant", content: message.content };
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
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    toolNames,
    toolResults,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

describe.skipIf(!live)(`a paid listing hire in the job room${live ? "" : ` (${room.skip ?? "set AGENC_JOB_ROOM_LIVE_AGENC"})`}`, () => {
  const tag = randomBytes(6).toString("hex");
  let base: string;
  let home: string;
  let program: string;
  let door: JobKeysDoor | undefined;
  let model: ScriptedModel | undefined;
  const env = (): NodeJS.ProcessEnv => ({
    ...process.env,
    ...(process.env.AGENC_JOB_ROOM_LIVE_HOME_DIR ? { HOME: process.env.AGENC_JOB_ROOM_LIVE_HOME_DIR } : {}),
    AGENC_HOME: home,
  });

  beforeAll(async () => {
    // Core refuses a home under a folder others may write to: no ancestor of this one may be group-writable.
    base = realpathSync(mkdtempSync(join(process.env.AGENC_JOB_ROOM_LIVE_TMP ?? "/tmp", "agenc-listing-hire-")));
    chmodSync(base, 0o700);
    home = join(base, "home");
    mkdirSync(home, { mode: 0o700 });
    model = await scriptedModel(`echo "room-$((6 * 7))-${tag}"`);
    writeFileSync(join(home, "config.toml"), [
      "config_version = 2",
      'model_provider = "deepseek"',
      'model = "deepseek-flash"',
      "",
      "[providers.deepseek]",
      `base_url = ${JSON.stringify(model.url)}`,
      "",
    ].join("\n"));
    door = await serveJobKeys({folder:join(base,"jobs"),
      readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, program, join(base, "jobs")),
      sessionEnv:()=>({DEEPSEEK_API_KEY:"stand-in-room-key", DEEPSEEK_BASE_URL:model!.url}),
      jobModel:()=>({provider:"deepseek",model:"deepseek-flash"})});
    program = join(base, "agenc-job-room.mjs");
    const built = spawnSync(process.execPath, [join(REPO, "scripts", "build-job-room.mjs"), "--arch", room.pin!.arch, "--out", program], { cwd: REPO, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`job room build failed: ${built.stderr}`);
  }, 300_000);
  afterAll(async () => {
    if (home !== undefined) spawnSync(agencCommand!, ["daemon", "stop"], { env: env(), encoding: "utf8", timeout: 60_000 });
    await door?.close();
    await model?.close();
    if (base !== undefined && process.env.AGENC_JOB_ROOM_LIVE_KEEP !== "1") rmSync(base, { recursive: true, force: true });
  });

  it(
    "lets the hire use the room's tool, and still writes its usage receipt",
    async () => {
      const roomDir = join(base, "jobs", "agent_1");
      mkdirSync(join(base, "jobs"), { recursive: true });
      const receipt = join(base, "receipt.json");
      // As the wallet's `{requestSource}` expands for a listing hire with a reserved model budget (earn.ts).
      const scope = { bundleDir: null, pin: null, receipt, hardBudget: true, task: "11111111111111111111111111111111" };
      const argv = [program, "job", roomDir, agencCommand!, "300", room.assetsDir!, "", "", "28", "boot:" + (monotonicMs() + 300_000), "external", JSON.stringify(scope),
        "Run one command in the room and report what it printed."];
      const child = spawn(process.execPath, argv, { env: env(), stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      const code = await new Promise<number | null>((done) => child.on("close", done));
      const said = `exit ${code}\nstdout: ${stdout}\nstderr: ${stderr}\ntools offered: ${model!.toolNames.join(", ")}`;
      expect(model!.toolResults.length,said).toBeGreaterThan(0);
      expect(stdout + stderr, said).not.toMatch(/unpriced_under_hard_cap/);
      expect(code, said).toBe(0);
      // The room ran the command: only the room computes this number.
      expect(model!.toolResults.join("\n"), said).toContain(`room-42-${tag}`);
      expect(stdout, said).toContain(`room-42-${tag}`);
      expect(stderr, said).toMatch(/Core asked to run .*: yes/);
      expect(existsSync(receipt), said).toBe(true);
      expect(JSON.parse(readFileSync(receipt, "utf8"))).toHaveProperty("costUsd");
    },
    600_000,
  );

  it(
    "delivers nothing when the agreed output file is missing, after asking for a repair",
    async () => {
      const roomDir = join(base, "jobs", "agent_2");
      const outbox = join(base, "outbox");
      mkdirSync(outbox, { recursive: true });
      // The verified spec's output agreement, as the wallet passes it in the scope.
      const scope = { bundleDir: null, pin: null, receipt: join(base, "receipt-2.json"), hardBudget: true, task: "11111111111111111111111111111111",
        outputs: { requiredFiles: ["report.csv"], allowTextOnly: false } };
      const argv = [program, "job", roomDir, agencCommand!, "300", room.assetsDir!, outbox, "agenc://files/", "28", "boot:" + (monotonicMs() + 300_000), "external", JSON.stringify(scope),
        "Run one command in the room and report what it printed."];
      const child = spawn(process.execPath, argv, { env: env(), stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
      const code = await new Promise<number | null>((done) => child.on("close", done));
      const said = `exit ${code}\nstdout: ${stdout}\nstderr: ${stderr}`;
      expect(code, said).not.toBe(0);
      expect(stdout, said).toBe("");
      expect(stderr, said).toMatch(/no delivery: The promised outputs need repair|could not finish the repair/);
    },
    600_000,
  );
});
