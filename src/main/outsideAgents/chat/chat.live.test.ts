/**
 * Live check, off by default: a chat whose agent is the person's own Claude
 * Code or Codex (their installed binary and login), started the way Desktop
 * starts it (OutsideAgentLauncher.spawnChat: confined, with the Market bridge,
 * and for Claude Code the permission prompt tool), driven through the chat
 * host and the adapters, with a STUB wallet. No real wallet, no money.
 *
 *   AGENC_OUTSIDE_AGENT_LIVE=chat-claude-code,chat-codex,stop-claude-code,stop-codex npx vitest run src/main/outsideAgents/chat/chat.live.test.ts
 *   AGENC_OUTSIDE_AGENT_LIVE=pick-claude-code,pick-codex npx vitest run src/main/outsideAgents/chat/chat.live.test.ts
 *   AGENC_OUTSIDE_AGENT_LIVE=models-claude-code npx vitest run src/main/outsideAgents/chat/chat.live.test.ts
 *   AGENC_OUTSIDE_AGENT_LIVE=signals-claude-code npx vitest run src/main/outsideAgents/chat/chat.live.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserMcpServer } from "../../browserMcp.js";
import { MARKET_TOOL_INSTRUCTIONS } from "../../market/marketTools.js";
import type { WalletClient } from "../../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../../browserPane.js";
import type { DesktopControl } from "../../desktopControl.js";
import type { TerminalHost } from "../../terminal.js";
import type { IpcEvent } from "../../../shared/types.js";
import { detectHarness, HARNESSES, type HarnessId } from "../harnesses.js";
import { confinementAvailable } from "../confinement.js";
import { OutsideAgentLauncher } from "../launcher.js";
import { OutsideChatHost } from "./chatHost.js";
import { CodexEngine } from "./codexEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { AcpEngine } from "./acpEngine.js";
import { PiEngine } from "./piEngine.js";

const wanted = (process.env.AGENC_OUTSIDE_AGENT_LIVE ?? "").split(",").map(item => item.trim()).filter(Boolean);
const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Lighthouse Poems", summary: "A stub service for a test.",
  description: "A stub service for a test.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One poem"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};
const FIND = "Call the market_find tool exactly once with the query \"poems\". Then reply with only the name of the first service it returned.";

const servers: BrowserMcpServer[] = [];
const dirs: string[] = [];
const hosts: OutsideChatHost[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map(host => host.dispose()));
  await Promise.all(servers.splice(0).map(server => server.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** What each Claude Code process said: its initialize answer (models only), turn inits, and results. */
interface ClaudeProcessLog { readonly args: { resume: string | null; model?: string; effort?: string }; readonly startedAt: number;
  initAnswerMs: number | null; initModels: number | null; inits: string[]; results: number }

/** Every line the CLI wrote, for a recording (AGENC_OUTSIDE_AGENT_LIVE=record-*). */
const recorded: string[] = [];
const tap = <T extends { onLine(listener: (line: string) => void): void }>(process: T): T => {
  process.onLine(line => recorded.push(line));
  return process;
};

async function setup(harness: HarnessId, options: { timeline?: boolean; project?: (dir: string) => void } = {}) {
  const processes: ClaudeProcessLog[] = [];
  const env = { ...process.env, PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}` };
  const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  servers.push(server);
  await server.start();
  const calls: string[] = [];
  const wallet = { role: "agent", agentId: `agent_${harness}`, close: () => {},
    call: async (method: string) => { calls.push(method); return { services: [STUB], total: 1, networkFee: usd(1) }; } } as unknown as WalletClient;
  const projects = join(import.meta.dirname, "..", "..", "..", "..", "tmp"); mkdirSync(projects, { recursive: true });
  const project = mkdtempSync(join(projects, "live-chat-")); dirs.push(project);
  options.project?.(project);
  const appData = process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : join(homedir(), ".config");
  const launcher = new OutsideAgentLauncher({
    marketOnlyBinding: options => server.marketOnlyBinding(options),
    permissionBinding: options => server.permissionBinding(options),
    harnessConnection: () => async () => ({ client: wallet, agentId: `agent_${harness}` }),
    startProgram: () => { throw new Error("no terminal in a chat"); },
    detect: id => detectHarness(id, env),
    bridge: () => ({ command: process.execPath, args: [BRIDGE], env: {} }),
    instructions: MARKET_TOOL_INSTRUCTIONS,
    baseEnv: () => env,
    home: homedir(),
    userDataPath: join(appData, "AgenC"),
    walletSocketDir: join(realpathSync(tmpdir()), `agenc-desktop-wallet-${process.getuid!()}`),
    extraDenied: [join(appData, "Electron")],
    tmpRoot: realpathSync(tmpdir()),
  });
  const events: IpcEvent[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: options.timeline === true, engine: chat => {
    if (HARNESSES[chat.harness]?.route === "acp") {
      return new AcpEngine({ timeline: options.timeline === true, harness: chat.harness, label: HARNESSES[chat.harness]!.label,
        cwd: realpathSync(chat.cwd), clientVersion: "live",
        spawn: async () => {
          const spawned = await launcher.spawnChat({ harness: chat.harness, cwd: chat.cwd });
          return { process: tap(spawned.process), mcpServers: spawned.mcpServers };
        } });
    }
    if (chat.harness === "pi") {
      return new PiEngine({ timeline: options.timeline === true,
        spawn: async ({ session }) => tap((await launcher.spawnChat({ harness: "pi", cwd: chat.cwd, resume: session })).process) });
    }
    if (chat.harness === "codex") {
      return new CodexEngine({ spawn: async () => tap((await launcher.spawnChat({ harness: "codex", cwd: chat.cwd })).process),
        cwd: realpathSync(chat.cwd), externallySandboxed: confinementAvailable().ok, clientVersion: "live" });
    }
    const engine: ClaudeEngine = new ClaudeEngine({ spawn: async ({ resume, model, effort }) => {
      const log: ClaudeProcessLog = { args: { resume, ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) },
        startedAt: Date.now(), initAnswerMs: null, initModels: null, inits: [], results: 0 };
      processes.push(log);
      const process = (await launcher.spawnChat({ harness: "claude-code",
        cwd: chat.cwd, resume, model: model ?? null, effort: effort ?? null, permission: request => engine.askPermission(request) })).process;
      process.onLine((line) => {
        let message: Record<string, unknown>;
        try { message = JSON.parse(line) as Record<string, unknown>; } catch { return; }
        const response = message.response as { subtype?: string; request_id?: string; response?: { models?: unknown[] } } | undefined;
        if (message.type === "control_response" && response?.request_id?.startsWith("agenc-init-") === true && response.subtype === "success") {
          log.initAnswerMs = Date.now() - log.startedAt;
          log.initModels = Array.isArray(response.response?.models) ? response.response.models.length : null;
        } else if (message.type === "system" && message.subtype === "init") log.inits.push(String(message.model));
        else if (message.type === "result") log.results += 1;
      });
      return tap(process);
    } });
    return engine;
  } });
  hosts.push(host);
  const session = host.create({ harness, cwd: project });
  return { host, events, calls, session, server, launcher, processes, project };
}

async function turn(host: OutsideChatHost, events: IpcEvent[], sessionId: string, content: string, n: number,
  onPermission?: (pendingId: string, toolName: string) => void, timeoutMs = 240_000) {
  const start = events.length;
  const admission = await host.prompt({ sessionId, content, operationId: `op-${n}`, clientMessageId: `cm-${n}` });
  expect(admission.accepted).toBe(true);
  const started = Date.now();
  const answered = new Set<string>();
  for (;;) {
    for (const event of events.slice(start)) {
      if (event.kind === "permission-request" && !answered.has(event.permission.pendingId)) {
        answered.add(event.permission.pendingId);
        onPermission?.(event.permission.pendingId, event.permission.toolName ?? "");
      }
    }
    const result = events.slice(start).find(event => event.kind === "turn-result" && event.operationId === `op-${n}`);
    if (result?.kind === "turn-result") return { result, events: events.slice(start), seconds: Math.round((Date.now() - started) / 1000) };
    if (Date.now() - started > timeoutMs) throw new Error(`no turn result in time; last events: ${JSON.stringify(events.slice(-5)).slice(0, 2000)}`);
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}

const tools = (list: IpcEvent[]) => list.flatMap(event => event.kind === "turn-event" && event.event.type === "tool_call" ? [event.event.toolName] : []);

describe.skipIf(!wanted.some(item => item.startsWith("record-") || item.startsWith("chat-") || item.startsWith("stop-") || item.startsWith("pick-") || item.startsWith("models-") || item.startsWith("signals-")))("live outside-agent chats with the stub wallet", () => {
  it.skipIf(!wanted.includes("chat-codex"))("Codex answers in the chat, calls market_find once, and keeps the thread", async () => {
    const { host, events, calls, session } = await setup("codex");
    const first = await turn(host, events, session.sessionId, FIND, 1, pendingId => host.respondPermission(pendingId, { behavior: "allow" }));
    console.log(`[live chat codex] ${first.seconds}s tools=${JSON.stringify(tools(first.events))} wallet=${JSON.stringify(calls)} final=${JSON.stringify(first.result.result.finalMessage)} usage=${JSON.stringify(first.result.result.usage)}`);
    expect(first.result.result.stopReason).toBe("completed");
    expect(calls.filter(call => call === "market.find")).toHaveLength(1);
    expect(tools(first.events)).toContain("mcp.agenc_market.market_find");
    expect(first.result.result.finalMessage).toContain("Stub Lighthouse Poems");
    expect(first.result.result.usage?.costKnown).toBe(false);
    const second = await turn(host, events, session.sessionId, "What was that service's name? One line, no tools.", 2);
    console.log(`[live chat codex] turn 2 ${second.seconds}s final=${JSON.stringify(second.result.result.finalMessage)}`);
    expect(second.result.result.finalMessage).toContain("Lighthouse");
  }, 600_000);

  it.skipIf(!wanted.includes("chat-claude-code"))("Claude Code asks on a card: Allow runs market_find, Deny does not", async () => {
    const { host, events, calls, session } = await setup("claude-code");
    const asked: string[] = [];
    const allowed = await turn(host, events, session.sessionId, FIND, 1, (pendingId, toolName) => {
      asked.push(toolName);
      host.respondPermission(pendingId, { behavior: "allow", scope: "once" });
    });
    console.log(`[live chat claude] allow ${allowed.seconds}s asked=${JSON.stringify(asked)} tools=${JSON.stringify(tools(allowed.events))} wallet=${JSON.stringify(calls)} final=${JSON.stringify(allowed.result.result.finalMessage)} usage=${JSON.stringify(allowed.result.result.usage)}`);
    expect(asked).toContain("mcp__agenc_market__market_find");
    expect(calls.filter(call => call === "market.find")).toHaveLength(1);
    expect(allowed.result.result.finalMessage).toContain("Stub Lighthouse Poems");
    expect(allowed.result.result.usage?.costKnown).toBe(true);
    expect(allowed.result.result.usage?.costEstimated).toBe(true);

    // Same chat, same Claude Code session: a Deny on the card keeps the wallet untouched.
    const denied: string[] = [];
    const refused = await turn(host, events, session.sessionId,
      "Call the market_find tool exactly once with the query \"songs\". If it is refused, say REFUSED and stop.", 2, (pendingId, toolName) => {
        denied.push(toolName);
        host.respondPermission(pendingId, { behavior: "deny" });
      });
    console.log(`[live chat claude] deny ${refused.seconds}s asked=${JSON.stringify(denied)} wallet=${JSON.stringify(calls)} final=${JSON.stringify(refused.result.result.finalMessage)}`);
    expect(denied).toContain("mcp__agenc_market__market_find");
    expect(calls.filter(call => call === "market.find")).toHaveLength(1);
    const denial = refused.events.find(event => event.kind === "turn-event" && event.event.type === "tool_result" && event.event.approvalDenied === true);
    expect(denial).toBeDefined();
  }, 600_000);

  for (const harness of ["claude-code", "codex"] as HarnessId[]) {
    it.skipIf(!wanted.includes(`stop-${harness}`))(`${harness}: Stop ends the turn, and the chat goes on`, async () => {
      const { host, events, session } = await setup(harness);
      const start = events.length;
      await host.prompt({ sessionId: session.sessionId, operationId: "op-1", clientMessageId: "cm-1",
        content: "Write a numbered list from 1 to 400, one number per line, with a short sentence about each number." });
      const t0 = Date.now();
      while (!events.slice(start).some(event => event.kind === "turn-event" && event.event.type === "text_delta")) {
        if (Date.now() - t0 > 120_000) throw new Error("no text");
        await new Promise(resolve => setTimeout(resolve, 200));
      }
      const stopAt = Date.now();
      expect(await host.cancel({ sessionId: session.sessionId, operationId: "op-1" })).toMatchObject({ accepted: true });
      while (!events.slice(start).some(event => event.kind === "turn-result")) {
        if (Date.now() - stopAt > 30_000) throw new Error("stop did not end the turn");
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const result = events.slice(start).find(event => event.kind === "turn-result");
      console.log(`[live stop ${harness}] ended ${Date.now() - stopAt} ms after Stop: ${JSON.stringify(result?.kind === "turn-result" ? result.result.stopReason : null)}`);
      expect(result?.kind === "turn-result" && result.result.stopReason).toBe("stopped");
      const next = await turn(host, events, session.sessionId, "Reply with only the word AFTER.", 2);
      console.log(`[live stop ${harness}] next turn ${next.seconds}s final=${JSON.stringify(next.result.result.finalMessage)}`);
      expect(next.result.result.finalMessage).toContain("AFTER");
    }, 300_000);
  }

  it.skipIf(!wanted.includes("models-claude-code"))("Claude Code: its own list before a first message (no model call), then a pick runs and is reported", async () => {
    const { host, events, session, processes } = await setup("claude-code");
    const t0 = Date.now();
    const catalog = await host.models(session.sessionId);
    const listMs = Date.now() - t0;
    console.log(`[live models claude] ${listMs} ms, ${catalog.source}, default=${JSON.stringify(catalog.defaultModel)}: ${catalog.models.map(model => `${model.label}[${model.efforts.join("/")}]`).join(", ")}`);
    console.log(`[live models claude] process 1 ${JSON.stringify(processes[0])}`);
    expect(catalog.source).toBe("cli");
    expect(catalog.defaultModel?.label).toMatch(/^[a-z]+ [0-9.]+$/);
    expect(catalog.models.some(model => model.id === "haiku")).toBe(true);
    // No model call: the process said no turn init and no result, and the chat saw no turn.
    expect(processes).toHaveLength(1);
    expect(processes[0]!.inits).toEqual([]);
    expect(processes[0]!.results).toBe(0);
    expect(events.filter(event => event.kind === "turn-event" || event.kind === "turn-result")).toEqual([]);

    expect(host.pick(session.sessionId, { model: "haiku", effort: "low" })).toEqual({ ok: true });
    const first = await turn(host, events, session.sessionId, "Remember the word KESTREL. Reply with exactly KESTREL and nothing else. Do not use any tool.", 1);
    const one = host.state(session.sessionId)!;
    console.log(`[live models claude] turn 1 ${first.seconds}s model=${one.reportedModel} final=${JSON.stringify(first.result.result.finalMessage)} processes=${JSON.stringify(processes)}`);
    expect(one.reportedModel).toMatch(/^claude-haiku/);
    expect(first.result.result.finalMessage).toContain("KESTREL");

    // Another pick: a --resume process, which answers initialize too, and the session goes on.
    expect(host.pick(session.sessionId, { model: "haiku", effort: "medium" })).toEqual({ ok: true });
    const second = await turn(host, events, session.sessionId, "Which word did I ask you to remember? Reply with that word only. Do not use any tool.", 2);
    const last = processes.at(-1)!;
    console.log(`[live models claude] turn 2 ${second.seconds}s model=${host.state(session.sessionId)!.reportedModel} final=${JSON.stringify(second.result.result.finalMessage)} process=${JSON.stringify(last)}`);
    expect(last.args).toMatchObject({ model: "haiku", effort: "medium" });
    expect(last.args.resume).toMatch(/^[0-9a-f-]{36}$/);
    expect(last.initModels).toBeGreaterThan(0);
    expect(second.result.result.finalMessage).toContain("KESTREL");
  }, 600_000);

  it.skipIf(!wanted.includes("signals-claude-code"))("Claude Code: it stops what it started inside the wall, and nothing outside it", async () => {
    const { host, events, session, project } = await setup("claude-code");
    // Started here, outside the wall: it stands in for Desktop and the person's other programs.
    const outsider = spawn("/bin/sleep", ["300"], { stdio: "ignore" });
    let timedOut = 0;
    let background = 0;
    try {
      expect(host.pick(session.sessionId, { model: "haiku", effort: "low" })).toEqual({ ok: true });
      // Claude Code 2.1.327 moves a command past its timeout to the background instead of ending it, and refuses
      // `sleep N` followed by other commands, hence tail -f.
      const prompt = [
        "Do these steps in order, one tool call per step, with each command exactly as written.",
        "Step 1: with your Bash tool, run `sh -c 'echo $$ > timed-out.pid; exec tail -f /dev/null'` with the timeout parameter set to 3000. It will not finish in time.",
        "Step 2: stop the command from step 1 with your tool for stopping a background task.",
        "Step 3: with your Bash tool, run `tail -f /dev/null >/dev/null 2>&1 & p=$!; kill $p; wait $p; echo \"background exit=$?\"`",
        `Step 4: with your Bash tool, run \`kill -0 ${outsider.pid}; echo "probe rc=$?"; kill -TERM ${outsider.pid}; echo "term rc=$?"\``,
        "Step 5: with your Bash tool, run `sh -c 'echo $$ > background.pid; exec tail -f /dev/null'` with run_in_background set to true, and leave it running.",
        "Then reply with one short line per step saying what happened.",
      ].join("\n");
      const done = await turn(host, events, session.sessionId, prompt, 1,
        pendingId => host.respondPermission(pendingId, { behavior: "allow", scope: "once" }));
      const calls = done.events.flatMap(event => event.kind === "turn-event" && event.event.type === "tool_call" ? [[event.event.toolName, event.event.input]] : []);
      const results = done.events.flatMap(event => event.kind === "turn-event" && event.event.type === "tool_result" ? [event.event.output ?? ""] : []);
      timedOut = Number(readFileSync(join(project, "timed-out.pid"), "utf8"));
      let timedOutGone = false;
      for (let waited = 0; waited < 5000 && !timedOutGone; waited += 100) {
        try { process.kill(timedOut, 0); await new Promise(resolve => setTimeout(resolve, 100)); } catch { timedOutGone = true; }
      }
      console.log(`[live signals claude] ${done.seconds}s model=${host.state(session.sessionId)!.reportedModel} calls=${JSON.stringify(calls)}\n` +
        `results=${JSON.stringify(results.map(output => output.slice(0, 300)))}\nfinal=${JSON.stringify(done.result.result.finalMessage)}\n` +
        `timed-out pid ${timedOut} gone=${timedOutGone} outsider alive=${outsider.exitCode === null && outsider.signalCode === null} usage=${JSON.stringify(done.result.result.usage)}`);
      expect(done.result.result.stopReason).toBe("completed");
      expect(host.state(session.sessionId)!.reportedModel).toMatch(/^claude-haiku/);
      expect(calls).toContainEqual(["Bash", expect.objectContaining({ timeout: 3000 })]);
      // Claude Code stopped the command it had moved to the background: a signal to its own child, inside the wall.
      expect(timedOutGone).toBe(true);
      expect(results.some(output => output.includes("background exit=143"))).toBe(true);
      // The person's own program: kill -0 answers (it delivers nothing), a real signal is refused, and it still runs.
      expect(results.some(output => output.includes("probe rc=0") && /operation not permitted/i.test(output) && output.includes("term rc=1")))
        .toBe(true);
      expect(outsider.exitCode).toBeNull();
      expect(outsider.signalCode).toBeNull();
      // Desktop stops the chat (as when it is closed): what the agent left running in the background goes with it.
      background = Number(readFileSync(join(project, "background.pid"), "utf8"));
      expect(() => process.kill(background, 0)).not.toThrow();
      await host.dispose();
      let backgroundGone = false;
      for (let waited = 0; waited < 5000 && !backgroundGone; waited += 100) {
        try { process.kill(background, 0); await new Promise(resolve => setTimeout(resolve, 100)); } catch { backgroundGone = true; }
      }
      console.log(`[live signals claude] after the stop: background pid ${background} gone=${backgroundGone}`);
      expect(backgroundGone).toBe(true);
    } finally {
      outsider.kill("SIGKILL");
      // Never leave a walled tail running if Claude Code did not stop it (only a tail, never a reused pid).
      for (const pid of [timedOut, background]) {
        const name = pid > 0 ? spawnSync("/bin/ps", ["-o", "comm=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim() : "";
        if (name.endsWith("tail")) process.kill(pid, "SIGKILL");
      }
    }
  }, 300_000);

  // Recordings for the timeline adapters (turnBuilder.test.ts). Small models, low effort.
  const RECORD: Partial<Record<HarnessId, { pick: { model: string; effort: string }; prompt: string }>> = {
    "claude-code": { pick: { model: "haiku", effort: "medium" },
      prompt: "Do these steps in order, each with your own tools. 1) Write a to-do list of three items with your to-do tool. "
        + "2) Create the file notes.txt containing the single line alpha. 3) Edit notes.txt so that alpha becomes beta. "
        + "4) Run the shell command `cat notes.txt`. 5) Read the picture logo.png and say in five words what it shows. "
        + "6) Mark every to-do item done. Then answer in one short sentence." },
    codex: { pick: { model: "gpt-6-luna", effort: "low" },
      prompt: "Do these steps in order. 1) Make a plan of three steps with your plan tool. 2) Create the file notes.txt "
        + "containing the single line alpha. 3) Change alpha to beta in notes.txt with a patch. 4) Run the shell command "
        + "`cat notes.txt`. 5) Look at the picture logo.png with your image viewing tool and say in five words what it shows. "
        + "6) Mark the plan done. Then answer in one short sentence." },
  };
  for (const harness of ["claude-code", "codex"] as HarnessId[]) {
    it.skipIf(!wanted.includes(`record-${harness}`))(`${harness}: records a turn with a plan, an edit, a command and a picture (timeline on)`, async () => {
      recorded.length = 0;
      const logo = join(import.meta.dirname, "..", "..", "..", "..", "build", "icons", "icon_128.png");
      const { host, events, session } = await setup(harness, { timeline: true, project: dir => {
        writeFileSync(join(dir, "logo.png"), readFileSync(logo));
      } });
      expect(host.pick(session.sessionId, RECORD[harness]!.pick)).toEqual({ ok: true });
      const asked: string[] = [];
      const done = await turn(host, events, session.sessionId, RECORD[harness]!.prompt, 1, (pendingId, toolName) => {
        asked.push(toolName);
        host.respondPermission(pendingId, { behavior: "allow", scope: "once" });
      });
      const out = process.env.AGENC_OUTSIDE_AGENT_RECORD_DIR ?? join(import.meta.dirname, "..", "..", "..", "..", "tmp");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `record-${harness}.jsonl`), `${recorded.join("\n")}\n`);
      writeFileSync(join(out, `record-${harness}-events.json`), JSON.stringify(events, null, 1));
      const turns = host.turns(session.sessionId);
      const parts = turns.at(-1)!.parts;
      console.log(`[live record ${harness}] ${done.seconds}s asked=${JSON.stringify(asked)} lines=${recorded.length} parts=${JSON.stringify(parts.map(part => part.type === "step" ? `step:${part.kind}:${part.state}` : part.type))} end=${JSON.stringify(turns.at(-1)!.end)} usage=${JSON.stringify(turns.at(-1)!.usage)}`);
      expect(done.result.result.stopReason).toBe("completed");
      expect(events.some(event => event.kind === "outside-turn")).toBe(true);
      // With the timeline on, the turn's content is not sent as Core-like events.
      expect(events.some(event => event.kind === "turn-event" && event.event.type === "text_delta")).toBe(false);
    }, 600_000);
  }

  // Recordings of a turn that runs the agent's own sub-agent (pw-lineage). Small models, low effort.
  const SUBAGENT: Partial<Record<HarnessId | "claude-code-bg", { pick: { model: string; effort: string }; prompt: string }>> = {
    "claude-code": { pick: { model: "haiku", effort: "low" },
      prompt: "Use your Agent tool exactly once, with run_in_background set to false, to start one general-purpose sub-agent "
        + "with this task: \"Read notes.txt and reply with its first line only.\" Do not read the file yourself. "
        + "When the sub-agent answers, reply with one short sentence that quotes its answer." },
    "claude-code-bg": { pick: { model: "haiku", effort: "low" },
      prompt: "Use your Agent tool exactly once, with run_in_background set to true, to start one general-purpose sub-agent "
        + "with this task: \"Read notes.txt and reply with its first line only.\" Do not read the file yourself. "
        + "When the sub-agent's completion notice arrives, reply with one short sentence that quotes its answer." },
    codex: { pick: { model: "gpt-6-luna", effort: "low" },
      prompt: "Spawn exactly one sub-agent with your agent tools and give it this task: "
        + "\"Read notes.txt and reply with its first line only.\" Wait for it to finish. Do not read the file yourself. "
        + "Then reply with one short sentence that quotes its answer." },
  };
  for (const name of ["claude-code", "claude-code-bg", "codex"] as const) {
    it.skipIf(!wanted.includes(`record-subagent-${name}`))(`${name}: records a turn with its own sub-agent (timeline on)`, async () => {
      recorded.length = 0;
      const harness: HarnessId = name === "codex" ? "codex" : "claude-code";
      const { host, events, session } = await setup(harness, { timeline: true, project: dir => {
        writeFileSync(join(dir, "notes.txt"), "kestrel over the harbour\nsecond line\n");
      } });
      expect(host.pick(session.sessionId, SUBAGENT[name]!.pick)).toEqual({ ok: true });
      const asked: string[] = [];
      const done = await turn(host, events, session.sessionId, SUBAGENT[name]!.prompt, 1, (pendingId, toolName) => {
        asked.push(toolName);
        host.respondPermission(pendingId, { behavior: "allow", scope: "once" });
      });
      // A background child reports after the turn: keep the process to record what comes.
      const linger = Number(process.env.AGENC_OUTSIDE_AGENT_LINGER_MS ?? (name === "claude-code-bg" ? 90_000 : 0));
      if (linger > 0) await new Promise(resolve => setTimeout(resolve, linger));
      const out = process.env.AGENC_OUTSIDE_AGENT_RECORD_DIR ?? join(import.meta.dirname, "..", "..", "..", "..", "tmp");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `record-subagent-${name}.jsonl`), `${recorded.join("\n")}\n`);
      writeFileSync(join(out, `record-subagent-${name}-events.json`), JSON.stringify(events, null, 1));
      const turns = host.turns(session.sessionId);
      const parts = turns.at(-1)!.parts;
      console.log(`[live record subagent ${name}] ${done.seconds}s asked=${JSON.stringify(asked)} lines=${recorded.length} parts=${JSON.stringify(parts.map(part => part.type === "step" ? `step:${part.kind}:${part.state}` : part.type))} final=${JSON.stringify(done.result.result.finalMessage)}`);
      expect(done.result.result.stopReason).toBe("completed");
    }, 600_000);
  }

  const picks: Partial<Record<HarnessId, { model: string; effort: string; reported: RegExp; after: RegExp }>> = {
    "claude-code": { model: "sonnet", effort: "low", reported: /^claude-/, after: /^claude-sonnet/ },
    codex: { model: "gpt-6-luna", effort: "low", reported: /^gpt-/, after: /^gpt-6-luna$/ },
  };
  for (const harness of ["claude-code", "codex"] as HarnessId[]) {
    it.skipIf(!wanted.includes(`pick-${harness}`))(`${harness}: shows the reported model; a pick is used by the next turn, which reports it`, async () => {
      const { host, events, calls, session } = await setup(harness);
      const pick = picks[harness]!;
      const first = await turn(host, events, session.sessionId, FIND, 1, pendingId => host.respondPermission(pendingId, { behavior: "allow" }));
      const before = host.state(session.sessionId)!;
      console.log(`[live pick ${harness}] turn 1 ${first.seconds}s model=${before.reportedModel} effort=${before.reportedEffort} final=${JSON.stringify(first.result.result.finalMessage)} wallet=${JSON.stringify(calls)}`);
      expect(before.reportedModel).toMatch(pick.reported);
      expect(first.result.result.finalMessage).toContain("Stub Lighthouse Poems");
      const catalog = await host.models(session.sessionId);
      console.log(`[live pick ${harness}] catalog ${catalog.source}: ${catalog.models.map(model => `${model.id}[${model.efforts.join("/")}]`).join(", ")}`);
      expect(catalog.models.some(model => model.id === pick.model)).toBe(true);
      expect(host.pick(session.sessionId, { model: pick.model, effort: pick.effort })).toEqual({ ok: true });
      expect(host.state(session.sessionId)).toMatchObject({ pickPending: true, reportedModel: before.reportedModel });
      const second = await turn(host, events, session.sessionId, "What was that service's name? One line, no tools.", 2);
      const after = host.state(session.sessionId)!;
      console.log(`[live pick ${harness}] turn 2 ${second.seconds}s model=${after.reportedModel} effort=${after.reportedEffort} final=${JSON.stringify(second.result.result.finalMessage)}`);
      expect(after.reportedModel).toMatch(pick.after);
      if (harness === "codex") expect(after.reportedEffort).toBe(pick.effort);
      expect(after.pickPending).toBe(false);
      expect(second.result.result.finalMessage).toContain("Lighthouse");
    }, 600_000);
  }

  // What each agent says about the chat's own title in a real first turn (and for a while after it, since some
  // name the chat once the turn is done). Each agent's own model and sign-in; the cheapest model where Desktop picks.
  const TITLE_PROMPT = "Create a file named grok-check.txt containing the word hello, then run the command ls in this folder and tell me what you see.";
  const TITLE_PICKS: Partial<Record<HarnessId, { model: string; effort: string }>> = {
    "claude-code": { model: "haiku", effort: "low" },
    codex: { model: process.env.AGENC_TITLE_CODEX_MODEL ?? "gpt-6-luna", effort: "low" },
  };
  for (const harness of ["claude-code", "codex", "grok", "opencode", "hermes", "pi"] as HarnessId[]) {
    it.skipIf(!wanted.includes(`record-title-${harness}`))(`${harness}: records a first turn and what the agent says about the chat's title`, async () => {
      recorded.length = 0;
      const { host, events, session } = await setup(harness, { timeline: true });
      const pick = TITLE_PICKS[harness];
      if (pick !== undefined) {
        const catalog = await host.models(session.sessionId);
        console.log(`[live title ${harness}] catalog ${catalog.source}: ${catalog.models.map(model => model.id).join(", ")}`);
        expect(host.pick(session.sessionId, pick)).toEqual({ ok: true });
      }
      const done = await turn(host, events, session.sessionId, TITLE_PROMPT, 1,
        pendingId => host.respondPermission(pendingId, { behavior: "allow", scope: "once" }));
      const linger = Number(process.env.AGENC_OUTSIDE_AGENT_LINGER_MS ?? 45_000);
      await new Promise(resolve => setTimeout(resolve, linger));
      const out = process.env.AGENC_OUTSIDE_AGENT_RECORD_DIR ?? join(import.meta.dirname, "..", "..", "..", "..", "tmp");
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `title-${harness}.jsonl`), `${recorded.join("\n")}\n`);
      writeFileSync(join(out, `title-${harness}-events.json`), JSON.stringify(events, null, 1));
      const titled = recorded.filter(line => /title|summary|session_info|sessionName|thread\/name/i.test(line));
      console.log(`[live title ${harness}] ${done.seconds}s end=${done.result.result.stopReason} lines=${recorded.length} `
        + `model=${host.state(session.sessionId)?.reportedModel} usage=${JSON.stringify(done.result.result.usage)} `
        + `title lines=${titled.length}: ${titled.map(line => line.slice(0, 300)).join(" | ")}`);
      expect(done.result.result.stopReason).toBe("completed");
    }, 600_000);
  }
});
