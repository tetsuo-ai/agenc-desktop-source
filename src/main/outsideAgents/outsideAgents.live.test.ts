/**
 * Live check, off by default: the person's real `claude -p` and `codex exec`
 * (their own installed binaries and logins), confined the way Desktop starts
 * them (bubblewrap on Linux, sandbox-exec on macOS), with the Market bridge
 * and a STUB wallet. Each is asked to call market_find once. No real wallet,
 * no money. Run it from a clean environment (env -i), as an app launch would.
 *
 *   AGENC_OUTSIDE_AGENT_LIVE=claude-code,codex npx vitest run src/main/outsideAgents/outsideAgents.live.test.ts
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { createServer, type Server } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, rmSync, chmodSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserMcpServer } from "../browserMcp.js";
import { MARKET_TOOL_INSTRUCTIONS } from "../market/marketTools.js";
import type { WalletClient } from "../../vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../browserPane.js";
import type { DesktopControl } from "../desktopControl.js";
import type { TerminalHost } from "../terminal.js";
import { BRIDGE_SOCKET_ENV, BRIDGE_TOKEN_ENV, buildHarnessLaunch, detectHarness, oneShotArgs, type HarnessId } from "./harnesses.js";
import { bubblewrapCommand, outsideAgentEnv, seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { writePrivate } from "./launcher.js";

const wanted = (process.env.AGENC_OUTSIDE_AGENT_LIVE ?? "").split(",").map(item => item.trim()).filter(Boolean);
const BRIDGE = join(import.meta.dirname, "market-bridge.mjs");
const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Lighthouse Poems", summary: "A stub service for a test.",
  description: "A stub service for a test.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One poem"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};
const PROMPT = "Call the market_find tool exactly once with the query \"poems\". Then reply with only the name of the first service it returned. Do not call any other tool.";

const servers: BrowserMcpServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.stop()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(file: string, args: readonly string[], env: Record<string, string>, cwd: string, timeoutMs: number) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.on("close", code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/**
 * macOS, no model and no login: what the wall lets a program do. Off by default:
 *   AGENC_OUTSIDE_AGENT_LIVE=mac-wall npx vitest run src/main/outsideAgents/outsideAgents.live.test.ts
 * The Keychain line uses a throwaway keychain file, never the login Keychain.
 */
describe.skipIf(process.platform !== "darwin" || !wanted.includes("mac-wall"))("macOS wall, without a model", () => {
  it("refuses private folders and the wallet's socket, and keeps Codex's writes in the project", async () => {
    // $TMPDIR is under /var, a link into /private: the plan gets the linked form, as Desktop's own paths are.
    const linked = mkdtempSync(join(tmpdir(), "agenc-wall-")); const root = realpathSync(linked); dirs.push(root);
    const project = join(root, "project"); const walletDir = join(root, "wallet"); const openDir = join(root, "open");
    for (const dir of [project, walletDir, openDir]) mkdirSync(dir);
    const listen = (path: string) => new Promise<Server>(resolve => { const server = createServer(socket => socket.end()); server.listen(path, () => resolve(server)); });
    const sockets = [await listen(join(walletDir, "w.sock")), await listen(join(openDir, "o.sock"))];
    const keychain = join(root, "probe.keychain-db");
    const security = (args: string[]) => spawnSync("/usr/bin/security", args, { encoding: "utf8" });
    expect(security(["create-keychain", "-p", "probe", keychain]).status).toBe(0);
    try {
      // Written the way src/main/macosKeychain.ts writes a provider key: /usr/bin/security, no access list.
      expect(security(["add-generic-password", "-a", "PROBE_KEY", "-s", "agenc.byoa.probe", "-U", "-w", "not-a-secret", keychain]).status).toBe(0);
      const appData = join(homedir(), "Library", "Application Support");
      const connect = `const s=require("net").connect(process.argv[1]);s.on("connect",()=>{console.log("open");process.exit(0)});s.on("error",e=>{console.log(e.code);process.exit(0)})`;
      // Looked up outside the wall: inside it, even whether these exist is refused.
      const privateFolders = [join(homedir(), ".ssh"), join(homedir(), ".agenc"), join(appData, "AgenC")].filter(path => existsSync(path));
      expect(privateFolders.length).toBeGreaterThan(0);
      const script = [
        ...privateFolders.map(path => `ls "${path}" >/dev/null 2>&1 && echo "read ${path}: open" || echo "read ${path}: refused"`),
        `echo "wallet socket: $("${process.execPath}" -e '${connect}' "${join(walletDir, "w.sock")}")"`,
        `echo "other socket: $("${process.execPath}" -e '${connect}' "${join(openDir, "o.sock")}")"`,
        `touch "${join(project, "probe")}" 2>/dev/null && echo "write project: open" || echo "write project: refused"`,
        `f="$HOME/.agenc-wall-probe-$$"; if touch "$f" 2>/dev/null; then rm -f "$f"; echo "write home: open"; else echo "write home: refused"; fi`,
        // Outside the home folder too: /Users/Shared is writable by every user on macOS.
        `f="/Users/Shared/.agenc-wall-probe-$$"; if touch "$f" 2>/dev/null; then rm -f "$f"; echo "write outside home: open"; else echo "write outside home: refused"; fi`,
        `f="$TMPDIR/agenc-wall-probe-$$"; if touch "$f" 2>/dev/null; then rm -f "$f"; echo "write temp: open"; else echo "write temp: refused"; fi`,
        `v=$(/usr/bin/security find-generic-password -a PROBE_KEY -s agenc.byoa.probe -w "${keychain}" 2>/dev/null) && echo "keychain item without access list: readable ($([ "$v" = not-a-secret ] && echo same value))" || echo "keychain item without access list: refused"`,
      ].join("\n");
      const results: Record<string, string> = {};
      for (const harness of ["claude-code", "codex"] as HarnessId[]) {
        const plan: ConfinementPlan = { harness, home: homedir(), cwd: project, userDataPath: join(appData, "AgenC"),
          controlSocketDir: openDir, walletSocketDir: join(linked, "wallet"), configDir: root, extraDenied: [join(appData, "Electron")], uid: process.getuid!() };
        const profile = join(root, `${harness}.sb`);
        const confined = seatbeltCommand(plan, { file: "/bin/sh", args: ["-c", script] }, profile);
        writePrivate(profile, confined.files[0]!.content);
        const env = { HOME: homedir(), PATH: "/usr/bin:/bin", TMPDIR: tmpdir() };
        const result = await run(confined.file, confined.args, env, project, 60_000);
        results[harness] = result.stdout;
        console.log(`[mac wall ${harness}] exit=${result.code}\n${result.stdout}${result.stderr ? `stderr: ${result.stderr}` : ""}`);
        for (const path of privateFolders) expect(result.stdout).toContain(`read ${path}: refused`);
        expect(result.stdout).toMatch(/wallet socket: EPERM|wallet socket: EACCES/);
        expect(result.stdout).toContain("other socket: open");
        expect(result.stdout).toContain("write project: open");
      }
      expect(results.codex).toContain("write home: refused");
      expect(results.codex).toContain("write outside home: refused");
      expect(results.codex).toContain("write temp: open");
    } finally {
      security(["delete-keychain", keychain]);
      for (const server of sockets) server.close();
    }
  }, 120_000);
});

describe.skipIf(wanted.length === 0)("live outside agents with the stub wallet", () => {
  for (const harness of ["claude-code", "codex"] as HarnessId[]) {
    it.skipIf(!wanted.includes(harness))(`${harness} calls market_find through the confined bridge`, async () => {
      const env = { ...process.env, PATH: `${join(homedir(), ".local", "bin")}:${process.env.PATH}` };
      const detection = await detectHarness(harness, env);
      expect(detection.installed).toBe(true);
      const server = new BrowserMcpServer({} as BrowserPane, {} as TerminalHost, async () => "",
        { ui: vi.fn(), window: vi.fn(), routine: vi.fn() } as unknown as DesktopControl);
      servers.push(server);
      await server.start();
      const calls: Array<[string, unknown]> = [];
      const wallet = { role: "agent", agentId: `agent_${harness}`, close: () => {},
        call: async (method: string, params: unknown) => { calls.push([method, params]); return { services: [STUB], total: 1, networkFee: usd(1) }; } } as unknown as WalletClient;
      const handle = server.marketOnlyBinding({ label: harness, market: { agentConnection: async () => ({ client: wallet, agentId: `agent_${harness}` }) } });
      const configDir = mkdtempSync(join(realpathSync(tmpdir()), "agenc-oa-")); dirs.push(configDir); chmodSync(configDir, 0o700);
      const projects = join(import.meta.dirname, "..", "..", "..", "tmp"); mkdirSync(projects, { recursive: true });
      const project = mkdtempSync(join(projects, "live-project-")); dirs.push(project);
      const launch = buildHarnessLaunch(harness, { cliPath: detection.path!, bridge: { command: process.execPath, args: [BRIDGE], env: {} },
        configDir, instructions: MARKET_TOOL_INSTRUCTIONS, externallySandboxed: true });
      for (const file of launch.files) writePrivate(join(configDir, file.name), file.content);
      const args = [...launch.args, ...oneShotArgs(harness, PROMPT)];
      const mac = process.platform === "darwin";
      // Where Desktop keeps its data on each system: the plan names the real folders, so the run proves they stay hidden.
      const appData = mac ? join(homedir(), "Library", "Application Support") : join(homedir(), ".config");
      const plan: ConfinementPlan = { harness, home: homedir(), cwd: project,
        userDataPath: join(appData, "AgenC"), controlSocketDir: join(handle.socketPath, ".."),
        walletSocketDir: join(realpathSync(tmpdir()), `agenc-desktop-wallet-${process.getuid!()}`), configDir,
        extraDenied: [join(appData, "Electron"), join(appData, "agenc-desktop")], uid: process.getuid!() };
      const confined = mac
        ? seatbeltCommand(plan, { file: launch.file, args }, join(configDir, "agenc-outside-agent.sb"))
        : bubblewrapCommand(plan, { file: launch.file, args });
      for (const file of confined.files) writePrivate(join(configDir, file.name), file.content);
      const childEnv = { ...outsideAgentEnv(env, harness), [BRIDGE_SOCKET_ENV]: handle.socketPath, [BRIDGE_TOKEN_ENV]: handle.token };
      expect(JSON.stringify(confined.args)).not.toContain(handle.token);
      const started = Date.now();
      const result = await run(confined.file, confined.args, childEnv, project, 240_000);
      const seconds = Math.round((Date.now() - started) / 1000);
      const tail = (value: string) => value.split(handle.token).join("[bearer]").slice(-1500);
      console.log(`[live ${harness}] exit=${result.code} ${seconds}s calls=${JSON.stringify(calls.map(call => call[0]))}\nstdout: ${tail(result.stdout)}\nstderr: ${tail(result.stderr)}`);
      expect(calls.map(call => call[0])).toContain("market.find");
      expect(result.stdout).toContain("Stub Lighthouse Poems");
    }, 300_000);
  }
});
