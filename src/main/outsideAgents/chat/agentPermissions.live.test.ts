/**
 * Live check, off by default: OpenCode and Pi chats on each permission choice, with the real binaries started the way
 * Desktop starts them (OutsideAgentLauncher.spawnChat: in the wall, with the Market bridge), driven through the chat
 * host and the engines, against a local OpenAI-compatible model (stubModel.ts) and a STUB wallet. No key, no money.
 * The agents read their settings from a private home made here, never the person's.
 *
 *   AGENC_PERMISSION_LIVE=opencode,pi AGENC_PERMISSION_LIVE_PATH=<folder with opencode and pi> npx vitest run src/main/outsideAgents/chat/agentPermissions.live.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BrowserMcpServer } from "../../browserMcp.js";
import { MARKET_TOOL_INSTRUCTIONS } from "../../market/marketTools.js";
import type { WalletClient } from "../../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../../browserPane.js";
import type { DesktopControl } from "../../desktopControl.js";
import type { TerminalHost } from "../../terminal.js";
import type { IpcEvent, PermissionMode } from "../../../shared/types.js";
import { detectHarness, HARNESSES, type HarnessId } from "../harnesses.js";
import { OutsideAgentLauncher } from "../launcher.js";
import { OutsideChatHost } from "./chatHost.js";
import { AcpEngine } from "./acpEngine.js";
import { PiEngine } from "./piEngine.js";
import { startStubModel, type StubModel } from "./stubModel.js";

const wanted = (process.env.AGENC_PERMISSION_LIVE ?? "").split(",").map(item => item.trim()).filter(Boolean);
const BRIDGE = join(import.meta.dirname, "..", "market-bridge.mjs");

let stub: StubModel;
let root: string;
let home: string;
let server: BrowserMcpServer;
const hosts: OutsideChatHost[] = [];

beforeAll(async () => {
  if (wanted.length === 0) return;
  stub = await startStubModel();
  root = mkdtempSync(join(realpathSync(tmpdir()), "perm-live-"));
  home = join(root, "home");
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  mkdirSync(join(home, ".config", "opencode"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "models.json"), JSON.stringify({ providers: { stub: { baseUrl: stub.url, api: "openai-completions",
    apiKey: "none", models: [{ id: "stub-1", name: "Stub" }] } } }));
  writeFileSync(join(home, ".pi", "agent", "settings.json"), JSON.stringify({ defaultProvider: "stub", defaultModel: "stub-1" }));
  // The person's own OpenCode settings say allow everything: Desktop's choice must still win.
  writeFileSync(join(home, ".config", "opencode", "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json",
    autoupdate: false, share: "disabled", model: "stub/stub-1", small_model: "stub/stub-1", permission: { edit: "allow", bash: "allow" },
    provider: { stub: { npm: "@ai-sdk/openai-compatible", name: "Stub", options: { baseURL: stub.url, apiKey: "none" }, models: { "stub-1": { name: "Stub" } } } } }));
  server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
    { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
  await server.start();
}, 60_000);

afterAll(async () => {
  if (wanted.length === 0) return;
  await Promise.all(hosts.splice(0).map(host => host.dispose()));
  await server.stop();
  await stub.close();
  rmSync(root, { recursive: true, force: true });
});

function setup(harness: HarnessId, mode: PermissionMode) {
  const env: Record<string, string> = { ...process.env as Record<string, string>, HOME: home,
    PATH: `${process.env.AGENC_PERMISSION_LIVE_PATH ?? ""}:${dirname(process.execPath)}:/usr/bin:/bin` };
  const wallet = { role: "agent", agentId: `agent_${harness}`, close: () => {}, call: async () => ({}) } as unknown as WalletClient;
  const project = mkdtempSync(join(root, `project-${harness}-`));
  const launcher = new OutsideAgentLauncher({
    marketOnlyBinding: options => server.marketOnlyBinding(options),
    permissionBinding: options => server.permissionBinding(options),
    harnessConnection: () => async () => ({ client: wallet, agentId: `agent_${harness}` }),
    startProgram: () => { throw new Error("no terminal in a chat"); },
    detect: id => detectHarness(id, env),
    bridge: () => ({ command: process.execPath, args: [BRIDGE], env: {} }),
    instructions: MARKET_TOOL_INSTRUCTIONS,
    baseEnv: () => env,
    home,
    userDataPath: join(home, ".config", "AgenC"),
    walletSocketDir: join(root, "wallet"),
    tmpRoot: realpathSync(tmpdir()),
  });
  const events: IpcEvent[] = [];
  const launched: (PermissionMode | undefined)[] = [];
  const host = new OutsideChatHost({ push: event => events.push(event), storePath: null, timeline: true, engine: chat => {
    if (HARNESSES[chat.harness]?.route === "acp") {
      return new AcpEngine({ timeline: true, harness: chat.harness, label: HARNESSES[chat.harness]!.label, cwd: realpathSync(chat.cwd), clientVersion: "live",
        ...(chat.agentSessionId !== null ? { sessionId: chat.agentSessionId } : {}),
        spawn: async ({ permissionMode }) => {
          launched.push(permissionMode);
          const spawned = await launcher.spawnChat({ harness: chat.harness, cwd: chat.cwd, ...(permissionMode ? { permissionMode } : {}) });
          return { process: spawned.process, mcpServers: spawned.mcpServers };
        } });
    }
    return new PiEngine({ timeline: true, ...(chat.agentSessionId !== null ? { sessionId: chat.agentSessionId } : {}),
      spawn: async ({ session, permissionMode }) => {
        launched.push(permissionMode);
        return (await launcher.spawnChat({ harness: "pi", cwd: chat.cwd, resume: session, ...(permissionMode ? { permissionMode } : {}) })).process;
      } });
  } });
  hosts.push(host);
  const session = host.create({ harness, cwd: project, permissionMode: mode });
  return { host, events, session, project, launched };
}

let seq = 0;
/** One turn. `answer` decides each ask: "allow", "deny", or "none" (never answered: the turn is stopped after 3 s). */
async function turn(host: OutsideChatHost, events: IpcEvent[], sessionId: string, content: string, answer: "allow" | "deny" | "none") {
  seq += 1;
  const op = `op-${seq}`;
  const start = events.length;
  const admission = await host.prompt({ sessionId, content, operationId: op, clientMessageId: `cm-${seq}` });
  expect(admission.accepted).toBe(true);
  const asked: string[] = [];
  const seen = new Set<string>();
  const began = Date.now();
  for (;;) {
    for (const event of events.slice(start)) {
      if (event.kind !== "permission-request" || seen.has(event.permission.pendingId)) continue;
      seen.add(event.permission.pendingId);
      asked.push(event.permission.toolName ?? "");
      if (answer === "allow") host.respondPermission(event.permission.pendingId, { behavior: "allow", scope: "once" });
      else if (answer === "deny") host.respondPermission(event.permission.pendingId, { behavior: "deny" });
      else setTimeout(() => void host.cancel({ sessionId, operationId: op }), 3000);
    }
    const result = events.slice(start).find(event => event.kind === "turn-result" && event.operationId === op);
    if (result?.kind === "turn-result") {
      const resolved = events.slice(start).filter(event => event.kind === "permission-resolved").length;
      return { asked, resolved, stop: result.result.stopReason, final: result.result.finalMessage ?? "" };
    }
    if (Date.now() - began > 180_000) throw new Error(`no turn result in time: ${JSON.stringify(events.slice(-4)).slice(0, 1500)}`);
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

for (const harness of ["opencode", "pi"] as HarnessId[]) {
  describe.skipIf(!wanted.includes(harness))(`${harness}: the chat's permission choice, live`, () => {
    it("Ask asks before an edit and a command; Allow runs them, Deny blocks them, no answer blocks; Edits and Full access", async () => {
      const { host, events, session, project, launched } = setup(harness, "default");
      const id = session.sessionId;
      const file = (name: string) => join(project, name);
      const log = (label: string, value: unknown) => console.log(`[perm live ${harness}] ${label} ${JSON.stringify(value)}`);

      const editAllow = await turn(host, events, id, `WRITE_FILE ${file("ask-allow-edit.txt")}`, "allow");
      log("ask allow edit", { ...editAllow, created: existsSync(file("ask-allow-edit.txt")) });
      expect(editAllow.asked.length).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("ask-allow-edit.txt"))).toBe(true);

      const editDeny = await turn(host, events, id, `WRITE_FILE ${file("ask-deny-edit.txt")}`, "deny");
      log("ask deny edit", { ...editDeny, created: existsSync(file("ask-deny-edit.txt")) });
      expect(editDeny.asked.length).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("ask-deny-edit.txt"))).toBe(false);

      const runAllow = await turn(host, events, id, `RUN_COMMAND ${file("ask-allow-run.txt")}`, "allow");
      log("ask allow command", { ...runAllow, created: existsSync(file("ask-allow-run.txt")) });
      expect(runAllow.asked.length).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("ask-allow-run.txt"))).toBe(true);

      const runDeny = await turn(host, events, id, `RUN_COMMAND ${file("ask-deny-run.txt")}`, "deny");
      log("ask deny command", { ...runDeny, created: existsSync(file("ask-deny-run.txt")) });
      expect(runDeny.asked.length).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("ask-deny-run.txt"))).toBe(false);

      // Nobody answers: the turn is stopped, the card closes, nothing ran.
      const dropped = await turn(host, events, id, `RUN_COMMAND ${file("ask-dropped-run.txt")}`, "none");
      log("ask no answer, stopped", { ...dropped, created: existsSync(file("ask-dropped-run.txt")) });
      expect(dropped.asked.length).toBeGreaterThanOrEqual(1);
      expect(dropped.resolved).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("ask-dropped-run.txt"))).toBe(false);

      expect(host.setPermissionMode({ sessionId: id, mode: "acceptEdits" }).applied).toBe(true);
      const editsEdit = await turn(host, events, id, `WRITE_FILE ${file("edits-edit.txt")}`, "deny");
      log("edits edit", { ...editsEdit, created: existsSync(file("edits-edit.txt")) });
      expect(editsEdit.asked).toEqual([]);
      expect(existsSync(file("edits-edit.txt"))).toBe(true);
      const editsRun = await turn(host, events, id, `RUN_COMMAND ${file("edits-run.txt")}`, "deny");
      log("edits command", { ...editsRun, created: existsSync(file("edits-run.txt")) });
      expect(editsRun.asked.length).toBeGreaterThanOrEqual(1);
      expect(existsSync(file("edits-run.txt"))).toBe(false);

      expect(host.setPermissionMode({ sessionId: id, mode: "bypassPermissions" }).applied).toBe(true);
      const fullEdit = await turn(host, events, id, `WRITE_FILE ${file("full-edit.txt")}`, "deny");
      const fullRun = await turn(host, events, id, `RUN_COMMAND ${file("full-run.txt")}`, "deny");
      log("full access", { edit: fullEdit, run: fullRun, created: [existsSync(file("full-edit.txt")), existsSync(file("full-run.txt"))] });
      expect(fullEdit.asked).toEqual([]);
      expect(fullRun.asked).toEqual([]);
      expect(existsSync(file("full-edit.txt"))).toBe(true);
      expect(existsSync(file("full-run.txt"))).toBe(true);
      log("launches", launched);
      expect(launched).toEqual(["default", "acceptEdits", "bypassPermissions"]);
    }, 900_000);
  });
}
