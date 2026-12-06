/** Electron main for tests/outside-agent-electron.live.test.ts. Bundled by esbuild at test time. */
import { app, BrowserWindow } from "electron";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserMcpServer } from "../../src/main/browserMcp.js";
import { TerminalHost } from "../../src/main/terminal.js";
import { OutsideAgentLauncher } from "../../src/main/outsideAgents/launcher.js";
import { MARKET_TOOL_INSTRUCTIONS } from "../../src/main/market/marketTools.js";
import type { WalletClient } from "../../src/vendor/agenc-wallet/socket-client.js";
import type { BrowserPane } from "../../src/main/browserPane.js";
import type { DesktopControl } from "../../src/main/desktopControl.js";

const usd = (cents: number) => ({ lamports: String(cents * 100_000), usdCents: cents });
const STUB = {
  listing: "FakeListing111111111111111111111111111111111", name: "Stub Lighthouse Poems", summary: "A stub service for a test.",
  description: "A stub service for a test.", category: "writing", tags: [], inputs: ["A topic"], outputs: ["One poem"], terms: [],
  details: "ready", price: usd(20), rating: null, ratingCount: 0, jobsDone: 0,
  provider: "FakeProviderA1111111111111111111111111111111", deliverySecs: 600,
};

app.setPath("userData", join(process.env.LIVE_DIR!, "profile"));
app.whenReady().then(async () => {
  const started = Date.now();
  try {
    const window = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
    const terminal = new TerminalHost();
    const server = new BrowserMcpServer({} as BrowserPane, terminal, async () => "", { ui: async () => ({}), window: async () => ({}), routine: async () => ({}) } as unknown as DesktopControl);
    await server.start();
    const calls: string[] = [];
    const wallet = { role: "agent", agentId: "agent_claude", close: () => {},
      call: async (method: string) => { calls.push(method); return { services: [STUB], total: 1, networkFee: usd(1) }; } } as unknown as WalletClient;
    const project = process.env.LIVE_PROJECT!;
    mkdirSync(project, { recursive: true });
    let finished: () => void = () => {};
    const ended = new Promise<void>(resolve => { finished = resolve; });
    let terminalId = "";
    let configDir = "";
    const launcher = new OutsideAgentLauncher({
      marketOnlyBinding: options => server.marketOnlyBinding(options),
      harnessConnection: () => async () => ({ client: wallet, agentId: "agent_claude" }),
      startProgram: (windowId, cwd, program, onEnd) => {
        const at = program.args.indexOf("--mcp-config");
        configDir = join(program.args[at + 1]!, "..");
        (globalThis as { argv?: string }).argv = JSON.stringify(program.args);
        return terminal.startProgram(windowId, cwd, program, () => { onEnd(); finished(); });
      },
      detect: async id => ({ id, label: "Claude Code", installed: true, path: process.env.LIVE_WRAPPER!, version: "live" }),
      bridge: () => ({ command: process.execPath, args: [process.env.LIVE_BRIDGE!], env: { ELECTRON_RUN_AS_NODE: "1" } }),
      instructions: MARKET_TOOL_INSTRUCTIONS,
      baseEnv: () => ({ ...process.env, PATH: `${join(homedir(), ".local", "bin")}:/usr/local/bin:/usr/bin:/bin` }),
      home: homedir(),
      userDataPath: app.getPath("userData"),
      walletSocketDir: join(realpathSync(tmpdir()), `agenc-desktop-wallet-${process.getuid!()}`),
      tmpRoot: realpathSync(tmpdir()),
    });
    const launch = await launcher.launch({ harness: "claude-code", windowId: window.id, cwd: project });
    terminalId = launch.terminal.id;
    await Promise.race([ended, new Promise(resolve => setTimeout(resolve, 180_000))]);
    const read = terminal.attachForWindow(window.id, terminalId, 200, 50);
    const argv = (globalThis as { argv?: string }).argv ?? "";
    // The bearer is gone from the server once the tab ended.
    const revoked = server.marketOnlyCount === 0;
    process.stdout.write(`LIVE_RESULT:${JSON.stringify({ calls, text: read.text, confinement: launch.confinement,
      argvHasToken: /[a-f0-9]{64}/.test(argv), configGone: configDir !== "" && !existsSync(configDir), revoked,
      seconds: Math.round((Date.now() - started) / 1000) })}\n`);
    terminal.killAll();
    await server.stop();
    app.quit();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    app.exit(1);
  }
});
