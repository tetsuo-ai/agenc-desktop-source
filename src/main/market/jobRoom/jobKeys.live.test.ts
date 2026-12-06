/**
 * A paid job reaches the seller's AI model with the person's own key, with a
 * real AgenC Core, the built job room program and the real room. The model is
 * a stand-in local server that REFUSES any request without the expected key
 * (HTTP 401), as a provider does. The key is where a person puts it: in
 * Desktop's environment, which this test plays (the door's `sessionEnv` reads
 * it the way `marketBoot.ts` does). The job program's own environment, Core's
 * daemon's and the room never have it.
 *
 *   AGENC_JOB_ROOM_ASSETS=<system files>      (scripts/build-job-room-image.sh)
 *   AGENC_JOB_ROOM_LIVE_AGENC=<agenc command>
 *   AGENC_JOB_ROOM_LIVE_TMP=<folder>          (optional: where the test's Core home goes, default /tmp)
 *   AGENC_JOB_ROOM_LIVE_HOME_DIR=<folder>     (optional: HOME for the job program and Core's daemon)
 */

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providerEnvOverrides } from "../../providerEnvOverrides.js";
import { walletRoomLaunch } from "../roomLaunch.js";
import { monotonicMs } from "./bootClock.js";
import { serveJobKeys, type JobKeysDoor } from "../jobKeys.js";
import { choosePaidJobModel, coreModelDefaults } from "../paidJobModel.js";
import { testRoom } from "./testRoom.js";

const room = testRoom();
const agencCommand = process.env.AGENC_JOB_ROOM_LIVE_AGENC;
const live = room.skip === null && agencCommand !== undefined && process.platform === "linux";
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../../..");
const KEY = `stand-in-${randomBytes(12).toString("hex")}`;
const CORE_CONFIG = ["config_version = 2", 'model_provider = "grok"', 'model = "grok-4.6"', "", "[providers.deepseek]", 'default_model = "deepseek-flash"', ""].join("\n");

interface KeyedModel {
  readonly url: string;
  readonly refused: number[];
  readonly answered: number[];
  readonly posts: string[];
  close(): Promise<void>;
}

/** A chat server that answers only with the right key, and then with a fixed sentence. */
async function keyedModel(answer: string): Promise<KeyedModel> {
  const refused: number[] = [];
  const answered: number[] = [];
  const posts: string[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (request.method === "POST") posts.push(request.url ?? "");
      if (request.headers.authorization !== `Bearer ${KEY}`) {
        refused.push(Date.now());
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Authentication Fails, Your api key is invalid", type: "authentication_error", code: "invalid_request_error" } }));
        return;
      }
      if (request.method === "GET" && /\/models$/.test(request.url ?? "")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "deepseek-flash", object: "model", owned_by: "test" }] }));
        return;
      }
      if (request.method !== "POST" || !/\/chat\/completions$/.test(request.url ?? "")) {
        response.writeHead(404).end();
        return;
      }
      answered.push(Date.now());
      let body: { stream?: boolean } = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as typeof body; } catch { /* answered all the same */ }
      const usage = { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 };
      if (body.stream === true) {
        const chunk = (choice: object, extra: object = {}): string =>
          `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 0, model: "deepseek-flash", choices: [choice], ...extra })}\n\n`;
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        response.write(chunk({ index: 0, delta: { role: "assistant", content: answer }, finish_reason: null }));
        response.write(chunk({ index: 0, delta: {}, finish_reason: "stop" }, { usage }));
        response.end("data: [DONE]\n\n");
      } else {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "c1", object: "chat.completion", created: 0, model: "deepseek-flash",
          choices: [{ index: 0, message: { role: "assistant", content: answer }, finish_reason: "stop" }], usage }));
      }
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    refused, answered, posts,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}

/** Every file under a folder, for a look that the key was written nowhere. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (entry.isFile() && statSync(path).size < 64 * 1024 * 1024) out.push(path);
  }
  return out;
}

describe.skipIf(!live)(`a paid job reaches the seller's AI model with the person's key${live ? "" : ` (${room.skip ?? "set AGENC_JOB_ROOM_LIVE_AGENC"})`}`, () => {
  const tag = randomBytes(6).toString("hex");
  let base: string;
  let home: string;
  let jobs: string;
  let program: string;
  let model: KeyedModel | undefined;
  let door: JobKeysDoor | undefined;
  /** What Desktop's environment holds: the person put their DeepSeek key there. */
  let desktopEnv: Record<string, string> = {};
  let selection = CORE_CONFIG;
  // The job program's environment, as the wallet starts it: no provider key.
  const env = (): NodeJS.ProcessEnv => {
    const out: NodeJS.ProcessEnv = { ...process.env,
      ...(process.env.AGENC_JOB_ROOM_LIVE_HOME_DIR ? { HOME: process.env.AGENC_JOB_ROOM_LIVE_HOME_DIR } : {}),
      AGENC_HOME: home };
    for (const name of Object.keys(out)) if (/API_KEY|_TOKEN|BASE_URL/.test(name)) delete out[name];
    return out;
  };
  const runProgram = async (agent: string, cents = 28, request = "Say the word you were told."): Promise<{ code: number | null; stdout: string; stderr: string }> => {
    const roomDir = join(jobs, agent);
    const argv = [program, "job", roomDir, agencCommand!, "300", room.assetsDir!, "", "", String(cents),
      "boot:" + (monotonicMs() + 300_000), "external", JSON.stringify({ task: "1".repeat(32), pin: null, receipt: null }), request];
    expect(argv.join(" ")).not.toContain(KEY);
    const childEnv = env();
    expect(JSON.stringify(childEnv)).not.toContain(KEY);
    const child = spawn(process.execPath, argv, { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    const code = await new Promise<number | null>((done) => child.on("close", done));
    return { code, stdout, stderr };
  };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(join(process.env.AGENC_JOB_ROOM_LIVE_TMP ?? "/tmp", "agenc-job-keys-")));
    chmodSync(base, 0o700);
    home = join(base, "home");
    mkdirSync(home, { mode: 0o700 });
    jobs = join(base, "market-jobs");
    model = await keyedModel(`The word is ${tag}.`);
    // The daemon's default provider, as on a tester's Mac before the tester changed it: xAI Grok,
    // with no Grok key anywhere. Only DeepSeek has a key (realtest2 bug 5).
    writeFileSync(join(home, "config.toml"), CORE_CONFIG);
    program = join(base, "agenc-job-room.mjs");
    const built = spawnSync(process.execPath, [join(REPO, "scripts", "build-job-room.mjs"), "--arch", room.pin!.arch, "--out", program], { cwd: REPO, encoding: "utf8" });
    if (built.status !== 0) throw new Error(`job room build failed: ${built.stderr}`);
    // Desktop's door, as marketBoot.ts opens it, over what Desktop's environment and key store hold.
    door = await serveJobKeys({
      folder: jobs,
      readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, program, jobs),
      sessionEnv: () => providerEnvOverrides(desktopEnv, {}, []),
      // As marketBoot.ts: a provider the seller has a key for, from Core's config and those keys.
      jobModel: (keys) => choosePaidJobModel({ env: keys, ...coreModelDefaults(selection) }),
    });
  }, 300_000);
  afterAll(async () => {
    await door?.close();
    if (home !== undefined) spawnSync(agencCommand!, ["daemon", "stop"], { env: env(), encoding: "utf8", timeout: 60_000 });
    await model?.close();
    if (base !== undefined && process.env.AGENC_JOB_ROOM_LIVE_KEEP !== "1") rmSync(base, { recursive: true, force: true });
  });

  it(
    "runs the job on DeepSeek, the provider with a key, though Core defaults to Grok, and writes the key nowhere",
    async () => {
      desktopEnv = { DEEPSEEK_API_KEY: KEY, DEEPSEEK_BASE_URL: model!.url };
      const { code, stdout, stderr } = await runProgram("agent_1");
      const said = `exit ${code}\nstdout: ${stdout}\nstderr: ${stderr}\nrefused ${model!.refused.length}, answered ${model!.answered.length}`;
      expect(code, said).toBe(0);
      expect(stdout, said).toContain(tag);
      expect(model!.answered.length, said).toBeGreaterThan(0);
      expect(stdout + stderr).not.toContain(KEY);
      for (const file of filesUnder(base)) {
        if (file.endsWith(".mjs") || file.includes(`${join(base, "home")}`) && /\.sqlite|\.db/.test(file)) continue;
        expect(readFileSync(file).includes(KEY), file).toBe(false);
      }
    },
    600_000,
  );

  it(
    "reports which provider refused the saved stand-in key",
    async () => {
      desktopEnv = { DEEPSEEK_API_KEY: "refused-stand-in-key", DEEPSEEK_BASE_URL: model!.url };
      const { code, stdout, stderr } = await runProgram("agent_2");
      const said = `exit ${code}\nstdout: ${stdout}\nstderr: ${stderr}`;
      // KEY_REFUSED_EXIT: the worker gives the job up at once instead of trying again.
      expect(code, said).toBe(78);
      expect(stdout, said).toBe("");
      // keyRefusalReason("deepseek"), written out so the same test runs against a program from before the door.
      expect(stderr, said).toContain("no delivery: the seller's AI model has no working key: add a deepseek key in Settings");
      expect(door!.missing()).toBe("deepseek");
    },
    600_000,
  );

  it("withholds a priced native Core request above one cent before any inference POST", async () => {
    desktopEnv = { DEEPSEEK_API_KEY: KEY, DEEPSEEK_BASE_URL: model!.url };
    selection = CORE_CONFIG.replace("deepseek-flash", "deepseek-v4-pro");
    try {
      const before = model!.posts.length;
      const sample = "Review this practice data. " + randomBytes(56000).toString("base64");
      const refused = await runProgram("agent_4", 1, sample);
      expect(refused.code, refused.stderr).not.toBe(0);
      expect(model!.posts.slice(before)).toEqual([]);
      const admitted = await runProgram("agent_5", 100, sample);
      expect(admitted.code, admitted.stderr).toBe(0);
      expect(model!.posts.slice(before)).toContain("/v1/chat/completions");
    } finally { selection = CORE_CONFIG; }
  }, 180000);

  it("stops before contacting the provider when the seller has no saved key", async () => {
    desktopEnv = { DEEPSEEK_BASE_URL: model!.url };
    const before = model!.answered.length + model!.refused.length;
    const result = await runProgram("agent_3");
    expect(result.code).toBe(78);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("no API key for paid jobs");
    expect(model!.answered.length + model!.refused.length).toBe(before);
  });
});
