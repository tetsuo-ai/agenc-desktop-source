import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));
import { createPluginBridgeFields, pluginMcpSave, pluginMcpSetEnabled } from "../src/main/daemon/plugins.js";
import type { runAgencCli } from "../src/main/daemon/cli.js";
import { buildPluginStatus } from "../src/main/pluginInventory.js";
import { parseSavePluginMcpServerRequest } from "../src/main/pluginRequests.js";
import { pluginUiSnapshotFrom } from "../src/renderer/src/components/plugins/pluginUiTypes.js";

const coreSource = process.env.AGENC_CORE_SOURCE;

it.skipIf(!coreSource)("roundtrips Desktop patches through the actual Core CLI in an isolated home", async () => {
  const source = resolve(coreSource!);
  const root = await mkdtemp(join(tmpdir(), "agenc-desktop-core-contract-"));
  try {
    await Promise.all(["workspace", "home", "plugins"].map((name) => mkdir(join(root, name))));
    const run: typeof runAgencCli = (args, options) => new Promise((accept, reject) => {
      const child = execFile(process.execPath, [
        "--import", join(source, "node_modules/tsx/dist/loader.mjs"),
        fileURLToPath(new URL("./fixtures/mcp-core-cli.mjs", import.meta.url)), ...args,
      ], {
        cwd: join(root, "workspace"),
        env: { PATH: process.env.PATH, HOME: root, AGENC_CORE_SOURCE: source, AGENC_MCP_TEST_ROOT: root, TSX_TSCONFIG_PATH: join(source, "runtime/tsconfig.json") },
        timeout: 30_000, maxBuffer: 1024 * 1024,
      }, (error, stdout, stderr) => error ? reject(new Error(stderr || stdout || error.message)) : accept(stdout));
      child.stdin?.end(options?.stdin);
    });
    const bridge = createPluginBridgeFields(run);
    const capabilities = JSON.parse(await run(["mcp", "capabilities", "--json"]));
    async function inventory() {
      const mcp: unknown = JSON.parse(await run(["mcp", "inventory", "--json"]));
      const status = buildPluginStatus({ mcpCapabilities: capabilities, mcp });
      expect(status.errors).toEqual([]);
      expect(JSON.stringify(status)).not.toContain("fixture-secret-never-render");
      return pluginUiSnapshotFrom(status);
    }
    const initial = parseSavePluginMcpServerRequest({
      name: "roundtrip", transport: "stdio", command: "fixture-never-executed",
      args: ["one argument with spaces", ""],
      env: [{ name: "API_KEY", configured: true, sensitive: true, value: "fixture-secret-never-render" }],
      envPassthrough: [],
    });
    await pluginMcpSave(bridge, initial);
    const first = (await inventory()).mcps[0]!;
    expect(first).toMatchObject({ name: "roundtrip", editable: true, enabled: true, args: initial.args });
    expect(first.env).toEqual([{ name: "API_KEY", configured: true, sensitive: true }]);
    expect(first.revision).toMatch(/^[a-f0-9]{64}$/u);
    const edit = { ...initial, originalName: first.name, revision: first.revision, env: first.env };
    await pluginMcpSave(bridge, edit);
    expect(await readFile(join(root, "home/config.toml"), "utf8")).toContain("fixture-secret-never-render");
    await pluginMcpSetEnabled(bridge, "roundtrip", false);
    const disabled = (await inventory()).mcps[0]!;
    expect(disabled.enabled).toBe(false);
    await expect(pluginMcpSave(bridge, edit)).rejects.toThrow("configuration changed");
    await pluginMcpSave(bridge, { ...edit, revision: disabled.revision, env: [{ name: "API_KEY", configured: false }] });
    expect(await readFile(join(root, "home/config.toml"), "utf8")).not.toContain("fixture-secret-never-render");
    const cleaned = (await inventory()).mcps[0]!;
    expect(cleaned.env).toEqual([]);
    await pluginMcpSave(bridge, {
      name: "roundtrip", originalName: "roundtrip", revision: cleaned.revision,
      transport: "http", url: "https://example.invalid/mcp", args: [], env: [], envPassthrough: [], oauth: null,
    });
    const remote = (await inventory()).mcps[0]!;
    expect(remote).toMatchObject({ transport: "http", target: "https://example.invalid/mcp", authenticationSupported: false, needsAuth: false });
    expect(remote.command).toBeUndefined();
    expect(remote.oauth).toBeUndefined();
    // No OAuth provider, network server or subprocess fixture is ever started;
    // this inventory path does not read native credential storage.
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
