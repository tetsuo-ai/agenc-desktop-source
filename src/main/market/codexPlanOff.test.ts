/**
 * 0.1.22, bug J part 2 (real-money test on a tester's Linux PC): with "ChatGPT plan (Codex login)" as the agent for
 * paid jobs, the room's check passed, the claim landed, and every attempt failed with "The job room could not complete
 * a model request within its limits." The plan's catalog marks every model it offers today `use_responses_lite` and
 * `code_mode_only`, while the Codex pinned in the room's image sends the standard Responses request. The lead's
 * decision: in 0.1.22 the plan takes no paid jobs at all (`CODEX_PLAN_PAID_JOBS`), said in one line everywhere
 * (`CODEX_PLAN_UNAVAILABLE`). 0.1.23 brings a Codex room image and a request in the plan's current format, and the
 * plan stays off there too (a product decision): its test request on mainnet still came back unreadable.
 *
 * 0.1.25 turns the plan on in every build, releases included (a product decision, 2026-12-04), after a plan-on test build
 * of 0.1.24 took a paid job on mainnet: its room delivered in about 2 minutes, Submit landed on the first try, and the
 * job paid $0.50. Only a throwaway test build switches it off now (AGENC_CODEX_PLAN_PAID_JOBS=0).
 *
 * Held here, while it is on (every release): Settings saves the plan and says its own line, the room's check takes it
 * on to its own checks, and the chat's setup and the tool words offer it. While it is off (run these tests with
 * AGENC_CODEX_PLAN_PAID_JOBS=0): Settings' choice of the plan is refused and nothing is saved; a plan chosen before
 * (as on that PC) says why in Settings and Home, counts as no key, and its room's check refuses every claim with those
 * words before the room starts or the login is read, so no money moves; a job claimed before is not run and goes back
 * (exit 78); the chat's worker setup refuses it, and the tool words no longer offer it. Codex on an OpenAI API key is
 * unchanged either way.
 */
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { build } from "esbuild";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { planPaidJobsDefine } from "../../../scripts/plan-paid-jobs.mjs";
import type { MarketEarningState, PaidSetupPlan } from "../../shared/market.js";
import { CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE, paidJobsOff } from "../../shared/paidAgent.js";
import { paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import type { AgentView, EarnFundingQuote } from "../../vendor/agenc-wallet/types.js";
import { installDesktopSchemaBoundary } from "../desktopSchemaBoundary.js";
import { CODEX_PLAN_WAS_OFF, keepJobFailure, keepRoomCheckResult, plainJobFailure, readRoomCheckFailure, takeJobFailure } from "./jobFailure.js";
import { serveJobKeys } from "./jobKeys.js";
import { KEY_REFUSED_EXIT } from "./jobRoom/job.js";
import { MarketHost } from "./marketHost.js";
import { MARKET_TOOL_INSTRUCTIONS, PAID_AGENT_WORDS, registerMarketTools } from "./marketTools.js";
import { paidAgentStore, paidRoomScope, ROOM_AGENT_ONLY } from "./paidAgent.js";
import { WORK_SETUP_STEP, WorkerSetupController, workerNextStep } from "./workerSetup.js";

it("ships the ChatGPT plan switched on for paid jobs from 0.1.25, and only the plan's switch; a throwaway test build may switch it off", () => {
  // The product decision (2026-12-04): a plan-on test build of 0.1.24 took a paid job on mainnet. Every build has the plan
  // on unless its environment says AGENC_CODEX_PLAN_PAID_JOBS=0, exactly, which a release refuses. Codex on an OpenAI
  // API key takes paid jobs as before.
  const offBuild = process.env.AGENC_CODEX_PLAN_PAID_JOBS === "0";
  expect(CODEX_PLAN_PAID_JOBS).toBe(!offBuild);
  expect(planPaidJobsDefine({})).toEqual({ __AGENC_CODEX_PLAN_PAID_JOBS__: "true" });
  for (const value of ["1", "true", "false", "no", "", " 0", "00"]) expect(planPaidJobsDefine({ AGENC_CODEX_PLAN_PAID_JOBS: value })).toEqual({ __AGENC_CODEX_PLAN_PAID_JOBS__: "true" });
  expect(planPaidJobsDefine({ AGENC_CODEX_PLAN_PAID_JOBS: "0" })).toEqual({ __AGENC_CODEX_PLAN_PAID_JOBS__: "false" });
  expect(paidJobsOff("codex-plan")).toBe(offBuild);
  for (const other of ["codex-api", "claude-code", "core", "grok", "pi-openai", undefined, null, "codex"]) expect(paidJobsOff(other)).toBe(false);
  // The off build's line, said only there.
  expect(CODEX_PLAN_UNAVAILABLE).toBe(
    "Not available in this version. Codex's job room needs an update for the models the ChatGPT plan offers today. Choose Claude Code or AgenC Core.",
  );
  expect(CODEX_PLAN_UNAVAILABLE).not.toMatch(/[–—]/);
});

it("makes the Market tools' offline catalog with this build's switch, saying what this build's tools say, in either build", async () => {
  // Outside agents read the catalog through the bridge (outsideAgents/market-bridge.mjs), never the app's live tools:
  // 0.1.24's still told them the plan cannot take paid jobs. It is made as scripts/update-market-tool-catalog.mjs makes
  // it, with the switch the build compiles in, and packaging ships it only beside an app built with the switch it
  // records (scripts/plan-paid-jobs.mjs, `assertCatalogPlanSwitch`).
  type Tool = { name: string; inputSchema: { properties: Record<string, { description?: string }> } };
  type Catalog = { instructions: string; tools: Tool[] };
  const server = new McpServer({ name: "agenc-market", version: "1.0.0" }, { instructions: MARKET_TOOL_INSTRUCTIONS });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, { agentConnection: () => { throw new Error("offline schema"); } }, null);
  const client = new Client({ name: "catalog", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  let made: Catalog;
  try {
    made = JSON.parse(JSON.stringify({ instructions: client.getInstructions(), tools: (await client.listTools()).tools })) as Catalog;
  } finally {
    await client.close();
    await server.close();
  }
  // What this build's catalog says of the plan follows this build's switch, on or off.
  const agentWords = (catalog: Catalog) => catalog.tools.find((tool) => tool.name === "market_work")!.inputSchema.properties.agent!.description ?? "";
  const offWords = "The ChatGPT plan (Codex login) cannot take paid jobs in this version";
  expect(agentWords(made).includes("ChatGPT plan or Codex login = codex-plan; ")).toBe(CODEX_PLAN_PAID_JOBS);
  expect(agentWords(made).includes(offWords)).toBe(!CODEX_PLAN_PAID_JOBS);
  const generated = execFileSync(process.execPath, [join(__dirname, "../../../scripts/update-market-tool-catalog.mjs"), "--stdout"], {
    encoding: "utf8",
    env: { ...process.env, AGENC_CODEX_PLAN_PAID_JOBS: CODEX_PLAN_PAID_JOBS ? "1" : "0" },
  });
  const { codexPlanPaidJobs, ...shipped } = JSON.parse(generated) as Catalog & { codexPlanPaidJobs: unknown };
  expect(codexPlanPaidJobs).toBe(CODEX_PLAN_PAID_JOBS);
  expect(shipped).toEqual(made);
});

it("says a plan job an earlier version refused as what happened then once the plan takes paid jobs, and as it was in an off build", () => {
  // Review of 0.1.25: a 0.1.24 job's failure, read after the update, still said "Not available in this version." in
  // Settings and on the failed job.
  const rooms = mkdtempSync(join(tmpdir(), "agenc-plan-was-off-"));
  keepJobFailure(join(rooms, "agent_1"), `job-room: no delivery: ${CODEX_PLAN_UNAVAILABLE}\n`);
  const lines = takeJobFailure(rooms, "agent_1");
  expect(lines).not.toBeNull();
  expect(plainJobFailure(lines!)).toBe(CODEX_PLAN_PAID_JOBS ? CODEX_PLAN_WAS_OFF : CODEX_PLAN_UNAVAILABLE);
  expect(CODEX_PLAN_WAS_OFF).toBe("The version of AgenC that ran this job did not let the ChatGPT plan take paid jobs. This version does.");
  expect(CODEX_PLAN_WAS_OFF).not.toMatch(/[–—]|\breal\b/);
});

const PLAN_LINE = "Paid jobs use Codex with your ChatGPT plan login.";

/** Market's host with Settings' state as a stand-in: no wallet, no login, no key is read anywhere. */
function host(options: { choice?: PaidAgentChoice; roomCheck?: () => string | null } = {}) {
  let choice: PaidAgentChoice = options.choice ?? "core";
  let takeJobs = false;
  const saved: PaidAgentChoice[] = [];
  const switched: boolean[] = [];
  let forgotten = false;
  const created = new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-plan-off-")),
    resolveService: () => null,
    resolveNode: () => null,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    paidAgentState: () => ({ choice, available: true, codexAvailable: true, chatgptConfigured: true }),
    setPaidAgent: async (next: PaidAgentChoice) => { saved.push(next); choice = next; },
    // marketBoot's own lines: the plan's is the one shown while the plan takes paid jobs.
    paidJobModel: () => choice === "codex-plan" ? PLAN_LINE : choice === "codex-api" ? "Paid jobs use Codex on your OpenAI API key." : "Paid jobs use Claude Code in the job room.",
    paidJobKeyMissing: () => false,
    earningChoice: { takeJobs: () => takeJobs, setTakeJobs: (on: boolean) => { switched.push(on); takeJobs = on; }, environment: () => null, room: () => ({ available: true }) },
    // The room's kept sentence, which Market forgets when another agent is chosen (as it removes the file then).
    ...(options.roomCheck && { roomCheckFailure: () => forgotten ? null : options.roomCheck!() }),
    forgetRoomCheck: () => { forgotten = true; },
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  } as never);
  return { host: created, saved, switched };
}

/** The chat's worker setup over a stand-in for Market, with `chosen` as the agent for paid jobs in Settings. */
function workerFixture(chosen: PaidAgentChoice = "core") {
  const agent = { id: "agent_1", name: "Worker", address: "worker-wallet", earn: { enabled: false, retired: false } } as AgentView;
  const funding = { quoteId: "fund", agentId: agent.id, expiresAt: 100, confirmAction: true, offerPrice: null } as EarnFundingQuote;
  const state = { environment: null, takeJobs: false, room: { available: true }, paidAgent: { choice: chosen, available: true } } as MarketEarningState;
  const plan = (paid: PaidRoomAgent): PaidSetupPlan => ({ agent: paid, name: paidRoomAgents[paid], roomMissing: false, roomBytes: 0, choose: true, uses: `Paid jobs use your ${paidRoomAgents[paid]} login on this computer.` });
  const setup = {
    network: () => "mainnet" as const,
    agent: vi.fn(async () => agent),
    room: () => state,
    paidPlan: vi.fn(plan),
    prepareRoom: vi.fn(async () => null),
    preparePaid: vi.fn(async () => null),
    finishRoom: vi.fn(async () => {}),
    quote: vi.fn(async () => funding),
    start: vi.fn(async () => agent),
    changed: vi.fn(),
    now: () => 20,
  };
  return { setup, agent, state, controller: new WorkerSetupController(setup) };
}

/** `market_work` as a chat lists it, with `controller` as its worker setup; `use` gets the client and the tool. */
async function marketWork(controller: WorkerSetupController, use: (client: Client, tool: { description?: string; inputSchema: { properties?: unknown } }) => Promise<void>) {
  const server = new McpServer({ name: "t", version: "1" });
  installDesktopSchemaBoundary(server);
  registerMarketTools(server, { agentConnection: async () => ({ client: {} as never, agentId: "agent_1" }), workerSetup: controller }, null, { guidanceInDescriptions: true });
  const client = new Client({ name: "c", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  try {
    await use(client, (await client.listTools()).tools.find((entry) => entry.name === "market_work")!);
  } finally {
    await client.close();
    await server.close();
  }
}

/**
 * The room's own program, built the way scripts/build-job-room.mjs builds it with the plan's switch as this run of the
 * tests has it, and the ChatGPT plan saved as Desktop saves it, with a stand-in login no test can renew. Call it inside
 * a describe: it builds the program before that describe's tests.
 */
function roomProgram() {
  const cred = { subject: "test-seller", access: "test-plan-access-for-a-room", expires: Date.now() + 3_600_000 };
  const login = { id: "codex" as const, current: vi.fn(async () => cred), renew: vi.fn(async () => cred) };
  const plainSealer = { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s).reverse(), decryptString: (b: Buffer) => Buffer.from(b).reverse().toString() };
  let base = "";
  let program = "";

  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "agenc-plan-off-room-"));
    program = join(base, "job-room.mjs");
    await build({
      entryPoints: [join(__dirname, "jobRoom", "main.ts")],
      outfile: program,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      logLevel: "silent",
      // The plan's switch as this build of the tests has it, as scripts/build-job-room.mjs sets it for the program.
      define: planPaidJobsDefine(),
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
    });
  }, 60_000);

  /** A folder of rooms with an agent for paid jobs saved in it, and Desktop's key door on it (a short path: a socket's is bounded). */
  async function rooms(agent: "codex-plan" | "codex-api") {
    const folder = join(mkdtempSync(join(tmpdir(), "apo-")), "market-jobs");
    mkdirSync(folder, { mode: 0o700 });
    const store = paidAgentStore(folder, plainSealer, { codex: login });
    if (agent === "codex-plan") await store.savePlan(cred);
    else await store.save("codex-api", "test-openai-key-for-a-room");
    const roomAgent = vi.fn((lifetime?: number) => store.freshLogin(lifetime ?? 0));
    const door = await serveJobKeys({ folder, roomAgent, sessionEnv: () => ({}) });
    const assets = join(folder, "..", "no-system-files");
    mkdirSync(assets);
    return { folder, assets, roomAgent, close: () => door.close() };
  }

  /**
   * Run the program as the wallet does: exactly its argv, no shell, a throwaway home. The key door keeps answering.
   * `wallet`: with the wallet's liveness pipe (fd 3) and its process id, as the wallet runs a claim's job.
   */
  function run(args: readonly string[], options: { wallet?: boolean } = {}): Promise<{ status: number | null; stdout: string; stderr: string }> {
    const scratch = mkdtempSync(join(base, "run-"));
    return new Promise((resolve, reject) => {
      const env = { HOME: scratch, TMPDIR: scratch, PATH: process.env.PATH ?? "/usr/bin:/bin", ...(options.wallet && { AGENC_JOB_WALLET_PID: String(process.pid) }) };
      const child = spawn(process.execPath, [program, ...args], { cwd: scratch, env, shell: false, stdio: options.wallet ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
      const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
      child.on("error", reject);
      child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
  }

  return { login, rooms, run };
}

describe.runIf(CODEX_PLAN_PAID_JOBS)("while the ChatGPT plan takes paid jobs (every release from 0.1.25)", () => {
  describe("Settings > Market", () => {
    it("saves the plan as the agent for paid jobs, says its own line, and Take jobs goes on", async () => {
      const { host: h, saved, switched } = host();
      expect(await h.setPaidAgent("codex-plan", undefined)).toMatchObject({ ok: true });
      expect(saved).toEqual(["codex-plan"]);
      const state = h.earningState();
      expect(state.paidAgent?.choice).toBe("codex-plan");
      expect(state.paidJobModel).toBe(PLAN_LINE);
      expect(state.noPaidJobKey).toBeUndefined();
      expect(await h.setTakeJobs(true)).toMatchObject({ ok: true });
      expect(switched).toEqual([true]);
      expect(JSON.stringify(h.earningState())).not.toContain(CODEX_PLAN_UNAVAILABLE);
    });

    it("a chat's setup card that chooses the plan saves it", async () => {
      const { host: h, saved } = host();
      const plan: PaidSetupPlan = { agent: "codex-plan", name: paidRoomAgents["codex-plan"], roomMissing: false, roomBytes: 0, choose: true, uses: "Paid jobs use your ChatGPT plan (Codex) login on this computer." };
      expect(await h.setUpPaidAgent("card", plan, new AbortController().signal, () => true)).toBeNull();
      expect(saved).toEqual(["codex-plan"]);
    });

    it("says what the room's check kept for a plan chosen before, as for any agent", async () => {
      const { host: h } = host({ choice: "codex-plan", roomCheck: () => "The selected agent needs its job room login." });
      h.noteWalletLine("earn agent_1: job room not ready: executor exited with code 1");
      expect(h.earningState().jobFailure).toBe("The selected agent needs its job room login.");
      h.noteWalletLine("earn agent_1: job room not ready: The first model turn exceeds this job's allowance.");
      expect(h.earningState().jobFailure).not.toBe(CODEX_PLAN_UNAVAILABLE);
    });
  });

  describe("the chat's worker setup", () => {
    it("sets up the plan named in the chat, and a plan chosen before, as any agent", async () => {
      const named = workerFixture();
      expect((await named.controller.request("agent_1", "codex-plan")).paid?.agent).toBe("codex-plan");
      const chosen = workerFixture("codex-plan");
      expect(workerNextStep(chosen.agent, chosen.state)).toBe(WORK_SETUP_STEP);
      expect(await chosen.controller.nextStep("agent_1")).toBe(WORK_SETUP_STEP);
      await chosen.controller.request("agent_1");
      expect(chosen.setup.quote).toHaveBeenCalled();
    });

    it("market_work's words offer the plan, and setup with it makes its card", async () => {
      const { controller } = workerFixture();
      await marketWork(controller, async (client, tool) => {
        expect(tool.description).toContain("(Claude Code, ChatGPT plan, Grok Build and so on)");
        const agent = (tool.inputSchema.properties as Record<string, { description?: string }>).agent!;
        expect(agent.description).toBe(PAID_AGENT_WORDS);
        const answer = await client.callTool({ name: "market_work", arguments: { action: "setup", agent: "codex-plan" } });
        expect((answer.content as Array<{ text: string }>)[0]!.text).not.toContain(CODEX_PLAN_UNAVAILABLE);
      });
      expect(controller.pending().map((card) => card.paid?.agent)).toEqual(["codex-plan"]);
      expect(PAID_AGENT_WORDS).toContain("ChatGPT plan or Codex login = codex-plan; ");
      expect(PAID_AGENT_WORDS).not.toContain("cannot take paid jobs in this version");
      expect(PAID_AGENT_WORDS).toContain("Codex with an OpenAI key = codex-api");
    });
  });

  describe.skipIf(process.platform === "win32")("the room's own program", () => {
    const room = roomProgram();

    it("takes a check before a claim on to the plan's own checks, with no off line said or kept", async () => {
      const at = await room.rooms("codex-plan");
      try {
        const check = await room.run(["self-test", at.assets, at.folder, ROOM_AGENT_ONLY, "admit", "external", "public"]);
        // No system files here: the check fails on the room, never on the plan's switch.
        expect(check.status).not.toBe(0);
        const report = JSON.parse(check.stdout.trim()) as { failure: string | null };
        expect(report.failure).not.toBe(CODEX_PLAN_UNAVAILABLE);
        expect(readRoomCheckFailure(at.folder, paidRoomScope(at.folder))).not.toBe(CODEX_PLAN_UNAVAILABLE);
      } finally {
        await at.close();
      }
    }, 120_000);

    it("gives a claim made for the plan back (exit 78) when Desktop's key door gave no login, never as another executor's", async () => {
      // Review of 0.1.25: with no answer from the door within its wait, the missing login read as Core's, and the job
      // exited 1 as another executor's, so the wallet never gave the claim back.
      for (const agent of ["codex-plan", "codex-api"] as const) {
        const at = await room.rooms(agent);
        // The door is gone: no answer for this job.
        await at.close();
        const scope = { task: "FakeTaskC11111111111111111111111111111111111", receipt: null, pin: null, executor: agent };
        const job = await room.run(["job", join(at.folder, "agent_1"), ROOM_AGENT_ONLY, "60", at.assets, "", "", "", "external", JSON.stringify(scope), "Write one line about the sea."], { wallet: true });
        expect(job.status, agent).toBe(KEY_REFUSED_EXIT);
        const said = "Desktop could not get the login for paid jobs. It tries again before the next job.";
        expect(job.stderr, agent).toContain(`job-room: no delivery: ${said}`);
        expect(job.stderr, agent).not.toContain("another executor");
        expect(at.roomAgent).not.toHaveBeenCalled();
        // Market says the same words for the job given back, never only that the program stopped with an error.
        const lines = takeJobFailure(at.folder, "agent_1");
        expect(lines, agent).not.toBeNull();
        expect(plainJobFailure(lines!), agent).toBe(said);
      }
    }, 120_000);

    it("does not give a plan job claimed before back with the off line", async () => {
      const at = await room.rooms("codex-plan");
      try {
        const job = await room.run(["job", join(at.folder, "agent_1"), ROOM_AGENT_ONLY, "60", at.assets, "", "", "", "Write one line about the sea."]);
        expect(job.stderr).not.toContain(CODEX_PLAN_UNAVAILABLE);
        const lines = takeJobFailure(at.folder, "agent_1");
        if (lines !== null) expect(plainJobFailure(lines)).not.toBe(CODEX_PLAN_UNAVAILABLE);
      } finally {
        await at.close();
      }
    }, 120_000);
  });
});

describe.skipIf(CODEX_PLAN_PAID_JOBS)("while the ChatGPT plan takes no paid jobs (a throwaway test build, AGENC_CODEX_PLAN_PAID_JOBS=0)", () => {
  describe("Settings > Market", () => {
    it("refuses the plan as the agent for paid jobs with its line, and saves nothing", async () => {
      const { host: h, saved } = host();
      const answer = await h.setPaidAgent("codex-plan", undefined);
      expect(answer).toMatchObject({ ok: false, message: CODEX_PLAN_UNAVAILABLE });
      expect(answer.state.paidAgent?.choice).toBe("core");
      expect(saved).toEqual([]);
      // Another agent, Codex on an OpenAI key included, is saved as before.
      expect(await h.setPaidAgent("codex-api", "test-openai-key-for-this-check")).toMatchObject({ ok: true });
      expect(await h.setPaidAgent("claude-code", undefined)).toMatchObject({ ok: true });
      expect(saved).toEqual(["codex-api", "claude-code"]);
    });

    it("a chat's setup card that would choose the plan stops at that step, with the same words", async () => {
      const { host: h, saved } = host();
      const plan: PaidSetupPlan = { agent: "codex-plan", name: paidRoomAgents["codex-plan"], roomMissing: false, roomBytes: 0, choose: true, uses: "Paid jobs use your ChatGPT plan (Codex) login on this computer." };
      expect(await h.setUpPaidAgent("card", plan, new AbortController().signal, () => true)).toBe(CODEX_PLAN_UNAVAILABLE);
      expect(saved).toEqual([]);
    });

    it("a plan chosen before says why as the paid job line for Settings and Home, counts as no key, and Take jobs stays off", async () => {
      const { host: h, switched } = host({ choice: "codex-plan" });
      const state = h.earningState();
      expect(state.paidAgent?.choice).toBe("codex-plan");
      expect(state.paidJobModel).toBe(CODEX_PLAN_UNAVAILABLE);
      expect(state.noPaidJobKey).toBe(true);
      expect(await h.setTakeJobs(true)).toMatchObject({ ok: false, message: CODEX_PLAN_UNAVAILABLE });
      expect(switched).toEqual([]);
      // Picking another agent is the way on: then it is as before.
      expect(await h.setPaidAgent("claude-code", undefined)).toMatchObject({ ok: true });
      expect(h.earningState()).toMatchObject({ paidJobModel: "Paid jobs use Claude Code in the job room." });
      expect(h.earningState().noPaidJobKey).toBeUndefined();
      expect(await h.setTakeJobs(true)).toMatchObject({ ok: true });
      expect(switched).toEqual([true]);
    });

    it("leaves Codex on an OpenAI key as it was", async () => {
      const { host: h, switched } = host({ choice: "codex-api" });
      expect(h.earningState()).toMatchObject({ paidJobModel: "Paid jobs use Codex on your OpenAI API key." });
      expect(h.earningState().noPaidJobKey).toBeUndefined();
      expect(await h.setTakeJobs(true)).toMatchObject({ ok: true });
      expect(switched).toEqual([true]);
    });

    it("says the room check's refusal before a claim in the same words (Settings and Home), until another agent is chosen", async () => {
      const { host: h } = host({ choice: "codex-plan", roomCheck: () => CODEX_PLAN_UNAVAILABLE });
      h.noteWalletLine("earn agent_1: job room not ready: executor exited with code 1");
      expect(h.earningState().jobFailure).toBe(CODEX_PLAN_UNAVAILABLE);
      // Choosing Claude Code: "Choose Claude Code or AgenC Core." is not left standing beside it.
      expect(await h.setPaidAgent("claude-code", undefined)).toMatchObject({ ok: true });
      expect(h.earningState().jobFailure).toBeUndefined();
    });

    it("says the same words when the wallet refused a claim before the room's check ran, over an older kept sentence", () => {
      // The PC's $1.00 request: "The first model turn exceeds this job's allowance." comes before any check runs.
      const { host: h } = host({ choice: "codex-plan", roomCheck: () => "Codex could not verify access to the plan model." });
      h.noteWalletLine("earn agent_1: job room not ready: The first model turn exceeds this job's allowance.");
      expect(h.earningState().jobFailure).toBe(CODEX_PLAN_UNAVAILABLE);
      // Another agent's refusal keeps the sentence its check kept.
      const other = host({ choice: "claude-code", roomCheck: () => "The selected agent needs its job room login." });
      other.host.noteWalletLine("earn agent_1: job room not ready: executor exited with code 1");
      expect(other.host.earningState().jobFailure).toBe("The selected agent needs its job room login.");
    });

    it("Market's own worker setup refuses the plan, named or chosen before, before any card", async () => {
      await expect(host().host.workerSetup.request("agent_1", "codex-plan")).rejects.toThrow(CODEX_PLAN_UNAVAILABLE);
      await expect(host({ choice: "codex-plan" }).host.workerSetup.request("agent_1")).rejects.toThrow(CODEX_PLAN_UNAVAILABLE);
    });
  });

  describe("the chat's worker setup", () => {
    const fixture = workerFixture;

    it("refuses the plan named in the chat with Settings' words: no card, no quote, nothing asked", async () => {
      const { setup, controller } = fixture();
      await expect(controller.request("agent_1", "codex-plan")).rejects.toThrow(CODEX_PLAN_UNAVAILABLE);
      expect(controller.pending()).toEqual([]);
      for (const step of [setup.agent, setup.paidPlan, setup.quote, setup.changed, setup.prepareRoom, setup.preparePaid]) expect(step).not.toHaveBeenCalled();
    });

    it("refuses a setup with no agent named while the plan is the one chosen, and list's next step says the same", async () => {
      const { setup, controller, agent, state } = fixture("codex-plan");
      await expect(controller.request("agent_1")).rejects.toThrow(CODEX_PLAN_UNAVAILABLE);
      expect(setup.quote).not.toHaveBeenCalled();
      expect(workerNextStep(agent, state)).toBe(CODEX_PLAN_UNAVAILABLE);
      expect(await controller.nextStep("agent_1")).toBe(CODEX_PLAN_UNAVAILABLE);
      // With another agent chosen, list's next step is the setup it was.
      expect(workerNextStep(agent, { ...state, paidAgent: { choice: "claude-code", available: true } })).toBe(WORK_SETUP_STEP);
    });

    it("sets up another agent the person names instead, and Codex on an OpenAI key as before", async () => {
      const chosenBefore = fixture("codex-plan");
      const card = await chosenBefore.controller.request("agent_1", "claude-code");
      expect(card.paid?.agent).toBe("claude-code");
      const api = fixture();
      expect((await api.controller.request("agent_1", "codex-api")).paid?.agent).toBe("codex-api");
    });

    it("market_work setup answers the chat with the refusal, and its words no longer offer the plan", async () => {
      const { controller } = fixture();
      const server = new McpServer({ name: "t", version: "1" });
      installDesktopSchemaBoundary(server);
      registerMarketTools(server, { agentConnection: async () => ({ client: {} as never, agentId: "agent_1" }), workerSetup: controller }, null, { guidanceInDescriptions: true });
      const client = new Client({ name: "c", version: "1" });
      const [a, b] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(a), client.connect(b)]);
      try {
        const answer = await client.callTool({ name: "market_work", arguments: { action: "setup", agent: "codex-plan" } });
        const said = JSON.parse((answer.content as Array<{ text: string }>)[0]!.text) as { ok: boolean; message: string };
        expect(said).toEqual({ ok: false, message: CODEX_PLAN_UNAVAILABLE });
        const tool = (await client.listTools()).tools.find((entry) => entry.name === "market_work")!;
        expect(tool.description).toContain("(Claude Code, Grok Build and so on)");
        expect(tool.description).not.toContain("ChatGPT plan,");
        const agent = (tool.inputSchema.properties as Record<string, { description?: string }>).agent!;
        expect(agent.description).toBe(PAID_AGENT_WORDS);
      } finally {
        await client.close();
        await server.close();
      }
      expect(PAID_AGENT_WORDS).not.toContain("= codex-plan");
      expect(PAID_AGENT_WORDS).toContain("The ChatGPT plan (Codex login) cannot take paid jobs in this version: say so, and never pass another agent in its place.");
      expect(PAID_AGENT_WORDS).toContain("Codex with an OpenAI key = codex-api");
    });
  });

  describe.skipIf(process.platform === "win32")("the room's own program", () => {
    const { login, rooms, run } = roomProgram();

    it("refuses every check before a claim in Settings' words, before the room starts or the login is read, and keeps them for Desktop", async () => {
      const at = await rooms("codex-plan");
      try {
        const scope = paidRoomScope(at.folder);
        keepRoomCheckResult(at.folder, { started: Date.now() - 60_000, scope }, { ok: false, said: "An earlier check's sentence." });
        // Settings' own check (no admission): refused too, and it keeps no result.
        const own = await run(["self-test", at.assets, at.folder, ROOM_AGENT_ONLY]);
        expect(own.status).toBe(1);
        expect(JSON.parse(own.stdout.trim())).toEqual({ ok: false, checks: [], failure: CODEX_PLAN_UNAVAILABLE, ms: 0 });
        expect(readRoomCheckFailure(at.folder, scope)).toBe("An earlier check's sentence.");
        // The wallet's check before a claim: a failed check stops the claim, so nothing is claimed and no money moves.
        for (const source of ["external", "own"]) {
          const check = await run(["self-test", at.assets, at.folder, ROOM_AGENT_ONLY, "admit", source, "public"]);
          expect(check.status).toBe(1);
          expect(JSON.parse(check.stdout.trim())).toMatchObject({ ok: false, failure: CODEX_PLAN_UNAVAILABLE });
          expect(readRoomCheckFailure(at.folder, scope)).toBe(CODEX_PLAN_UNAVAILABLE);
        }
        // The plan's login was never asked for: not through the key door, not renewed.
        expect(at.roomAgent).not.toHaveBeenCalled();
        expect(login.current).not.toHaveBeenCalled();
        expect(login.renew).not.toHaveBeenCalled();
      } finally {
        await at.close();
      }
    }, 120_000);

    it("does not run a plan job claimed before: exit 78 gives the claim back, without asking for the login, and Market says why", async () => {
      const at = await rooms("codex-plan");
      try {
        const job = await run(["job", join(at.folder, "agent_1"), ROOM_AGENT_ONLY, "60", at.assets, "", "", "", "Write one line about the sea."]);
        expect(job.status).toBe(KEY_REFUSED_EXIT);
        expect(job.stdout).toBe("");
        expect(job.stderr).toContain(`job-room: no delivery: ${CODEX_PLAN_UNAVAILABLE}`);
        expect(at.roomAgent).not.toHaveBeenCalled();
        // What Desktop reads when the wallet reports the failed job, and the plain reason it puts on the job.
        const lines = takeJobFailure(at.folder, "agent_1");
        expect(lines).not.toBeNull();
        expect(plainJobFailure(lines!)).toBe(CODEX_PLAN_UNAVAILABLE);
      } finally {
        await at.close();
      }
    }, 120_000);

    it("leaves Codex on an OpenAI key to its own checks", async () => {
      const at = await rooms("codex-api");
      try {
        const check = await run(["self-test", at.assets, at.folder, ROOM_AGENT_ONLY, "admit", "external", "public"]);
        expect(check.status).not.toBe(0);
        const report = JSON.parse(check.stdout.trim()) as { failure: string | null };
        expect(report.failure).not.toBe(CODEX_PLAN_UNAVAILABLE);
        expect(readRoomCheckFailure(at.folder, paidRoomScope(at.folder))).not.toBe(CODEX_PLAN_UNAVAILABLE);
      } finally {
        await at.close();
      }
    }, 120_000);
  });
});
