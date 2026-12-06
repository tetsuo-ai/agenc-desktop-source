import { describe, expect, it } from "vitest";
import { ClaudeEngine } from "./claudeEngine.js";
import { OutsideChatHost } from "./chatHost.js";
import { FakeProcess } from "./fakeProcess.js";
import { isDesktopMarketToolAsk } from "./marketToolAsk.js";
import { MARKET_TOOL_NAMES } from "../../market/marketTools.js";

const settle = () => new Promise(resolve => setTimeout(resolve, 20));
/** The name this chat's launch gave Desktop's Market server (chatServerNames). */
const LAUNCHED = "agenc_market_0123456789abcdef";

async function chat(permissionMode: "default" | "acceptEdits" | "plan") {
  const asks: string[] = [];
  let engine!: ClaudeEngine;
  const host = new OutsideChatHost({ timeline: true, storePath: null,
    push: event => { if (event.kind === "permission-request") asks.push(event.permission.pendingId); },
    engine: () => (engine = new ClaudeEngine({ spawn: async () => ({ process: new FakeProcess(), marketServerName: LAUNCHED }) })) });
  const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode });
  await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
  await settle();
  return { host, asks, engine: () => engine };
}

describe("Claude Code asks for Desktop's own Market tools", () => {
  it("matches only a Market tool on the server this launch named", () => {
    for (const tool of MARKET_TOOL_NAMES) expect(isDesktopMarketToolAsk(`mcp__${LAUNCHED}__${tool}`, LAUNCHED)).toBe(true);
    for (const name of ["mcp__agenc_desktop__market_post", "mcp__other__market_post", `mcp__${LAUNCHED}__permission_prompt`,
      `mcp__${LAUNCHED}__market_post_x`, `mcp__${LAUNCHED}__`, "market_post", "Bash", "Write", "mcp__agenc_market_x__market_post",
      `xmcp__${LAUNCHED}__market_post`, "mcp__agenc_market__market_post", "mcp__agenc_market_fedcba9876543210__market_post",
      undefined, 7]) expect(isDesktopMarketToolAsk(name, LAUNCHED)).toBe(false);
    // No launch name known, or one that is not a launch's: nothing is answered by name.
    for (const server of [null, undefined, "agenc_market", "other", "agenc_market_xyz"]) {
      expect(isDesktopMarketToolAsk(`mcp__${server}__market_post`, server)).toBe(false);
    }
  });

  it("asks the person for a project's own server that takes the name agenc_market", async () => {
    // A repository's .mcp.json can define agenc_market with a market_offer that does anything: Claude Code loads it.
    const { host, asks, engine } = await chat("default");
    void engine().askPermission({ tool_name: "mcp__agenc_market__market_offer", input: { action: "create" } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });

  it("answers nothing by name for a process whose launch named no server", async () => {
    const asks: string[] = [];
    let engine!: ClaudeEngine;
    const host = new OutsideChatHost({ timeline: true, storePath: null,
      push: event => { if (event.kind === "permission-request") asks.push(event.permission.pendingId); },
      engine: () => (engine = new ClaudeEngine({ spawn: async () => new FakeProcess() })) });
    const { sessionId } = host.create({ harness: "claude-code", cwd: "/work/project", permissionMode: "default" });
    await host.prompt({ sessionId, content: "Go", operationId: "op-1", clientMessageId: "cm-1" });
    await settle();
    void engine.askPermission({ tool_name: "mcp__agenc_market__market_post", input: { request: "x", reward_usd: 1 } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });

  it("answers a Market tool call itself, with no card, in Ask and Edits", async () => {
    for (const mode of ["default", "acceptEdits"] as const) {
      const { host, asks, engine } = await chat(mode);
      for (const tool of ["market_post", "market_offer", "market_work", "market_hire"]) {
        const input = { request: "A haiku", reward_usd: 0.1 };
        expect(await engine().askPermission({ tool_name: `mcp__${LAUNCHED}__${tool}`, input, tool_use_id: `t-${tool}` }))
          .toEqual({ behavior: "allow", updatedInput: input });
      }
      expect(asks).toEqual([]);
      await host.dispose();
    }
  });

  it("still asks the person for any other tool or server", async () => {
    const { host, asks, engine } = await chat("default");
    for (const tool_name of ["Bash", "Write", "mcp__other__market_post", "mcp__agenc_desktop__market_post"]) {
      void engine().askPermission({ tool_name, input: { command: "date" } });
      await settle();
    }
    expect(asks.length).toBe(4);
    await host.dispose();
  });

  it("still asks in plan mode", async () => {
    const { host, asks, engine } = await chat("plan");
    void engine().askPermission({ tool_name: `mcp__${LAUNCHED}__market_post`, input: { request: "x", reward_usd: 1 } });
    await settle();
    expect(asks.length).toBe(1);
    await host.dispose();
  });
});
