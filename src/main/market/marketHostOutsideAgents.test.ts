/**
 * Each outside agent (a person's own Claude Code or Codex) hires as a wallet
 * agent of its own, made by the host on first use, asking every time until
 * the person gives it a budget. Against the real wallet service on practice
 * money; skipped without a built agenc-protocol checkout (AGENC_PROTOCOL_DIR).
 */
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runMarketTool } from "../../vendor/agenc-wallet/tools.js";
import { findOnPath } from "../../shared/commandLaunch.js";
import { MarketHost } from "./marketHost.js";
import type { MarketHostState } from "../../shared/market.js";
import { HARNESSES } from "../outsideAgents/harnesses.js";

const checkout = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(__dirname, "..", "..", "..", "..", "agenc-protocol"),
  "packages", "agenc-wallet", "dist", "cli.js");
const node = findOnPath("node", process.env);
const live = existsSync(checkout) && node !== null;

let host: MarketHost | null = null;
afterEach(async () => { await host?.stop(); host = null; });

function start(userDataPath = mkdtempSync(join(tmpdir(), "agenc-market-outside-")), states: MarketHostState[] = []): MarketHost {
  host = new MarketHost({
    userDataPath,
    resolveService: () => ({ file: checkout, kind: "checkout" }),
    resolveNode: () => node!,
    serviceEnv: () => ({ PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }),
    unlockSecret: () => randomBytes(32),
    earnExecutor: () => null,
    onState: state => { states.push(state); }, onEvent: () => {}, log: () => {},
  });
  return host;
}

const claude = { scope: HARNESSES["claude-code"].scope, name: HARNESSES["claude-code"].label };
const codex = { scope: HARNESSES.codex.scope, name: HARNESSES.codex.label };

describe.skipIf(!live)("outside agents' own wallet agents (practice money)", () => {
  it("makes one agent per CLI on first use, asking every time, apart from the chats' agent", async () => {
    const current = start();
    await current.setNetwork("sandbox");
    const chats = current.state.agentId!;
    const [a, b] = await Promise.all([current.outsideAgentConnection(claude), current.outsideAgentConnection(claude)]);
    expect(a.agentId).toBe(b.agentId);
    expect(a.agentId).not.toBe(chats);
    expect(a.client.role).toBe("agent");
    const other = await current.outsideAgentConnection(codex);
    expect(other.agentId).not.toBe(a.agentId);

    const overview = await current.call("overview", {});
    const agents = (overview as { result: { agents: { id: string; name: string; scope: string | null; budgetCents: number }[] } }).result.agents;
    expect(agents.find(agent => agent.id === a.agentId)).toMatchObject({ name: "Claude Code", scope: claude.scope, budgetCents: 0 });
    expect(agents.find(agent => agent.id === other.agentId)).toMatchObject({ name: "Codex", scope: codex.scope, budgetCents: 0 });
    expect(agents).toHaveLength(3);
    // A chat is never handed an outside agent, whatever its folder.
    expect((await current.agentConnection(claude.scope)).agentId).toBe(chats);
    expect((await current.agentConnection()).agentId).toBe(chats);

    // Its connection reaches no owner request, and a hire waits for the person.
    await expect(a.client.call("overview", {})).rejects.toMatchObject({ code: "NOT_ALLOWED" });
    const found = await runMarketTool(a.client, a.agentId, "market_find", { query: "haiku" });
    expect(found.services?.length).toBeGreaterThan(0);
    const hiring = runMarketTool(a.client, a.agentId, "market_hire", { service: found.services![0]!.id, request: "A haiku about the sea." });
    let approval: { id: string; agentId?: string } | undefined;
    for (let attempt = 0; attempt < 100 && approval === undefined; attempt += 1) {
      const list = await current.call("approvals.list", {});
      if (list.ok) approval = (list.result as { approvals: { id: string; agentId?: string }[] }).approvals[0];
      if (approval === undefined) await new Promise(done => setTimeout(done, 50));
    }
    expect(approval).toBeDefined();
    expect(await current.call("approvals.decide", { approvalId: approval!.id, approve: false })).toMatchObject({ ok: true });
    const refused = await hiring;
    expect(refused.ok).toBe(false);
  }, 120_000);

  it("keeps where each one last used Market, with the money it used, and says so to the window", async () => {
    const userData = mkdtempSync(join(tmpdir(), "agenc-market-outside-"));
    const states: MarketHostState[] = [];
    const current = start(userData, states);
    await current.setNetwork("sandbox");
    // Making the agent's line (Connect) is not a use.
    await current.outsideAgentConnection(claude);
    expect(current.state.places).toEqual({});
    await current.outsideAgentConnection(claude, "chat");
    expect(current.state.places?.[claude.scope]?.place).toBe("chat");
    expect(states.at(-1)?.places?.[claude.scope]?.place).toBe("chat");
    await current.outsideAgentConnection(claude, "terminal");
    await current.outsideAgentConnection(codex, "app");
    expect(current.state.places).toMatchObject({ [claude.scope]: { place: "terminal" }, [codex.scope]: { place: "app" } });
    const file = join(userData, "wallet", "places.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await current.stop();
    host = null;

    // The next start reads it back.
    const again = start(userData);
    expect(again.state.network).toBe("sandbox");
    expect(again.state.places).toMatchObject({ [claude.scope]: { place: "terminal" }, [codex.scope]: { place: "app" } });
    await again.stop();
    host = null;
    // Real money keeps its own: practice's uses are not said there.
    const real = mkdtempSync(join(tmpdir(), "agenc-market-outside-"));
    mkdirSync(join(real, "wallet"), { recursive: true });
    writeFileSync(join(real, "wallet", "desktop.json"), JSON.stringify({ network: "mainnet" }));
    copyFileSync(file, join(real, "wallet", "places.json"));
    expect(start(real).state.places).toEqual({});
  }, 120_000);

  it("refuses a scope that is not an outside agent's", async () => {
    const current = start();
    await expect(current.outsideAgentConnection({ scope: "/home/someone/project", name: "x" })).rejects.toThrow(/Not an outside agent/);
  });
});
