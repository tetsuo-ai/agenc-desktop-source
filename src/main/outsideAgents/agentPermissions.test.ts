import { calls, marketServer, modes } from "../../../tests/helpers/market-words.js";
/**
 * The chat's permission choice for OpenCode and Pi (agentPermissions.ts): OpenCode's own settings per choice, and
 * Desktop's Pi extension, run here against a stand-in for Pi's extension API (docs/extensions.md: `pi.on("tool_call")`,
 * `ctx.ui.confirm`, `{ block, reason }`).
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OPENCODE_CONFIG_CONTENT_ENV, OPENCODE_PERMISSION_ENV, PI_PERMISSION_FILE, PI_PERMISSION_TITLE, opencodePermission, opencodePermissionEnv,
  dshPermissionPatch, piPermissionExtension, piPermissionLaunch,
} from "./agentPermissions.js";
import { outsidePermissionChoices } from "../../shared/outsideAgents.js";
import type { PermissionMode } from "../../shared/types.js";

const dir = mkdtempSync(join(tmpdir(), "agenc-pi-ext-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Handler = (event: { toolName: string; toolCallId: string; input: unknown }, ctx: unknown) => Promise<unknown>;

/** Loads the extension for a choice and hands back its tool_call hook. */
async function hook(mode: PermissionMode): Promise<Handler> {
  const source = piPermissionExtension(mode);
  if (source === null) throw new Error("no extension");
  const file = join(dir, `ext-${mode}-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(file, source);
  const module = await import(pathToFileURL(file).href) as { default: (pi: { on: (name: string, handler: Handler) => void }) => void };
  const handlers: Record<string, Handler> = {};
  module.default({ on: (name, handler) => { handlers[name] = handler; } });
  expect(Object.keys(handlers)).toEqual(["tool_call"]);
  return handlers.tool_call!;
}

/** A context whose confirm answers `answer` (or throws), recording what it was asked. */
function context(answer: boolean | "throw", hasUI = true) {
  const asked: Array<{ title: string; message: string; options: unknown }> = [];
  const signal = new AbortController().signal;
  return { asked, signal, ctx: { hasUI, signal, ui: { confirm: async (title: string, message: string, options: unknown) => {
    asked.push({ title, message, options });
    if (answer === "throw") throw new Error("dialog gone");
    return answer;
  } } } };
}

describe("DeepSeek Harness permission presets", () => {
  it("offers only the three shipped presets and keeps Ask and unsupported Plan read-only", () => {
    expect(outsidePermissionChoices("dsh")).toEqual(["default", "acceptEdits", "bypassPermissions"]);
    for (const [mode, preset, approval] of [
      [undefined, "read-only", "ask"], ["default", "read-only", "ask"], ["plan", "read-only", "ask"],
      ["acceptEdits", "workspace-write", "ask"], ["bypassPermissions", "danger-full-access", "never"],
    ] as const) {
      const [patch] = JSON.parse(dshPermissionPatch(mode));
      expect(patch.id).toBe("permission");
      expect(patch.config.defaultPreset).toBe(preset);
      expect(patch.config.presets[preset]).toEqual({ sandbox: preset, approval });
    }
  });
});

describe("OpenCode: its own permission settings per choice", () => {
  it("asks for edits, commands and fetches on Ask; allows edits on Edits; allows all on Full access", () => {
    expect(opencodePermission("default")).toEqual({ edit: "ask", bash: "ask", webfetch: "ask" });
    expect(opencodePermission("acceptEdits")).toEqual({ edit: "allow", bash: "ask", webfetch: "ask" });
    expect(opencodePermission("bypassPermissions")).toEqual({ edit: "allow", bash: "allow", webfetch: "allow" });
    // Plan is never offered for OpenCode; asked anyway, it asks for everything.
    expect(opencodePermission("plan")).toEqual({ edit: "ask", bash: "ask", webfetch: "ask" });
    expect(OPENCODE_PERMISSION_ENV).toBe("OPENCODE_PERMISSION");
    expect(outsidePermissionChoices("opencode")).toEqual(["default", "acceptEdits", "bypassPermissions"]);
  });

  it("goes to 1.19.6 in OPENCODE_PERMISSION and to 2.x in OPENCODE_CONFIG_CONTENT, the person's own content kept", () => {
    expect(OPENCODE_CONFIG_CONTENT_ENV).toBe("OPENCODE_CONFIG_CONTENT");
    const ask = { edit: "ask", bash: "ask", webfetch: "ask" };
    const env = opencodePermissionEnv("default", undefined);
    expect(JSON.parse(env.OPENCODE_PERMISSION)).toEqual(ask);
    expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT)).toEqual({ permission: ask });
    // The person's own: other settings kept, Desktop's keys last (2.x takes the last matching rule).
    const own = opencodePermissionEnv("acceptEdits", '{ "theme": "x", "permission": { "bash": "allow", "*": "allow" }, }');
    const content = JSON.parse(own.OPENCODE_CONFIG_CONTENT) as { theme: string; permission: Record<string, string> };
    expect(content.theme).toBe("x");
    expect(Object.entries(content.permission)).toEqual([["*", "allow"], ["edit", "allow"], ["bash", "ask"], ["webfetch", "ask"]]);
    // A shorthand ("allow" for every action) stays as the first rule.
    expect(Object.entries((JSON.parse(opencodePermissionEnv("default", '{"permission":"allow"}').OPENCODE_CONFIG_CONTENT) as {
      permission: Record<string, string> }).permission)).toEqual([["*", "allow"], ...Object.entries(ask)]);
    // Content OpenCode could not read anyway: Desktop's settings alone.
    expect(JSON.parse(opencodePermissionEnv("default", "not json").OPENCODE_CONFIG_CONTENT)).toEqual({ permission: ask });
    expect(JSON.parse(opencodePermissionEnv("default", "[1]").OPENCODE_CONFIG_CONTENT)).toEqual({ permission: ask });
  });
});

describe("Pi: Desktop's extension", () => {
  it("is left out on Full access, and loaded from the run's private folder otherwise", () => {
    expect(piPermissionExtension("bypassPermissions")).toBeNull();
    expect(piPermissionLaunch("bypassPermissions", "/cfg", (...parts) => parts.join("/"))).toEqual({ files: [], args: [] });
    const launch = piPermissionLaunch("default", "/cfg", (...parts) => parts.join("/"));
    expect(piPermissionLaunch(undefined, "/cfg", (...parts) => parts.join("/"))).toEqual(launch);
    expect(launch.args).toEqual(["-e", `/cfg/${PI_PERMISSION_FILE}`]);
    expect(launch.files).toEqual([{ name: PI_PERMISSION_FILE, content: piPermissionExtension("default") }]);
    expect(outsidePermissionChoices("pi")).toEqual(["default", "acceptEdits", "bypassPermissions"]);
  });

  it("Ask: a command, a write and an edit ask with Desktop's title; yes runs it, no blocks it", async () => {
    const onCall = await hook("default");
    for (const toolName of ["bash", "write", "edit", "some_extension_tool"]) {
      const yes = context(true);
      expect(await onCall({ toolName, toolCallId: "c1", input: { command: "ls" } }, yes.ctx)).toBeUndefined();
      expect(yes.asked).toHaveLength(1);
      expect(yes.asked[0]!.title).toBe(PI_PERMISSION_TITLE);
      expect(JSON.parse(yes.asked[0]!.message)).toEqual({ tool: toolName, callId: "c1", input: { command: "ls" } });
      // The turn's abort signal goes with the question, so a stopped turn ends it as a no.
      expect(yes.asked[0]!.options).toEqual({ signal: yes.signal });
      const no = context(false);
      expect(await onCall({ toolName, toolCallId: "c2", input: {} }, no.ctx)).toEqual({ block: true, reason: "The person did not allow this in AgenC Desktop." });
    }
  });

  it("never asks for a read or a tool with its own card, in any choice", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const onCall = await hook(mode);
      for (const toolName of ["read", "grep", "find", "ls", "mcp__agenc_market__market_find", "mcp__agenc_market__market_hire", "mcp__agenc_market__desktop_messages_send"]) {
        const probe = context(false);
        expect(await onCall({ toolName, toolCallId: "c", input: {} }, probe.ctx)).toBeUndefined();
        expect(probe.asked).toEqual([]);
      }
    }
  });

  it("asks for a tool of any other MCP server, in any choice", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const onCall = await hook(mode);
      for (const toolName of ["mcp__notes__delete", "mcp__agenc_market__delete", "mcp__agenc_market_2__market_find", "mcp__agenc_market_2__desktop_messages_send"]) {
        const probe = context(false);
        expect(await onCall({ toolName, toolCallId: "c", input: { id: 1 } }, probe.ctx)).toMatchObject({ block: true });
        expect(JSON.parse(probe.asked[0]!.message)).toEqual({ tool: toolName, callId: "c", input: { id: 1 } });
      }
    }
  });

  it("Edits: writes and edits run without asking, a command still asks", async () => {
    const onCall = await hook("acceptEdits");
    for (const toolName of ["write", "edit"]) {
      const probe = context(false);
      expect(await onCall({ toolName, toolCallId: "c", input: {} }, probe.ctx)).toBeUndefined();
      expect(probe.asked).toEqual([]);
    }
    const no = context(false);
    expect(await onCall({ toolName: "bash", toolCallId: "c", input: { command: "rm x" } }, no.ctx)).toMatchObject({ block: true });
    expect(no.asked).toHaveLength(1);
  });

  it("blocks when nobody can answer: no UI, or the question failed or was dismissed", async () => {
    const onCall = await hook("default");
    const noUi = context(true, false);
    expect(await onCall({ toolName: "bash", toolCallId: "c", input: {} }, noUi.ctx)).toMatchObject({ block: true });
    expect(noUi.asked).toEqual([]);
    expect(await onCall({ toolName: "bash", toolCallId: "c", input: {} }, context("throw").ctx)).toMatchObject({ block: true });
    // Pi's RPC mode resolves a timed out or aborted confirm as false; anything but true is a no.
    const odd = { hasUI: true, ui: { confirm: async () => "yes" } };
    expect(await onCall({ toolName: "bash", toolCallId: "c", input: {} }, odd)).toMatchObject({ block: true });
  });
});

describe("Pi through its own Market connection", () => {
  it.each(modes)("%s counts cards and sends for history, send, ask and reply", async mode => {
    const market = await marketServer(); // Pi's own mcp.json has no chat id.
    const onCall = piPermissionExtension(mode) === null ? null : await hook(mode);
    try {
      for (const [tool, input] of calls) {
        const { asked, ctx } = context(true);
        const before = market.writes.length;
        const read = input.action === "history";
        const blocked = await onCall?.({ toolName: `mcp__agenc_market__${tool}`, toolCallId: "c", input }, ctx);
        const ok = !blocked && (await market.call(tool, input)).ok;
        expect(ok).toBe(read || mode !== "plan");
        expect(market.writes.length - before).toBe(Number(!read && mode !== "plan"));
        expect(asked).toHaveLength(Number(!read && ["default", "acceptEdits"].includes(mode)));
        if (asked.length) expect(JSON.parse(asked[0]!.message).input).toEqual(input);
      }
    } finally { await market.close(); }
    // A later run with the switch off must not inherit Full access.
    if (mode === "bypassPermissions") expect(piPermissionLaunch(undefined, "/cfg", join).args).toContain("-e");
  });
});
