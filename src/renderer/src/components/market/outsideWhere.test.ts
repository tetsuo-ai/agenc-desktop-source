import { describe, expect, it } from "vitest";
import type { MarketConnectionView } from "../../../../shared/outsideAgents.js";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";
import { outsideWhere, walletShowsUse } from "./MarketConnect.js";

const NOW = Date.UTC(2026, 10, 19, 22, 0, 0);
const MINUTE = 60_000;

function view(connected: boolean, lastUsedAt: number | null): MarketConnectionView {
  return {
    id: "claude-code", label: "Claude Code", installed: true, version: "2.1.0", cannotConnect: null, connected, lastUsedAt,
    connectSentence: "", disconnectSentence: "", note: null, undoSentence: null,
  };
}

describe("where the line of a person's own coding agent says it used Market", () => {
  it("names the place this money was last used from, with when", () => {
    expect(outsideWhere("Claude Code", { place: "chat", at: NOW - 2 * MINUTE }, null, false, NOW)).toBe("in a chat, used 2 minutes ago");
    expect(outsideWhere("Claude Code", { place: "terminal", at: NOW }, null, false, NOW)).toBe("in a terminal tab, used just now");
    expect(outsideWhere("Claude Code", { place: "app", at: NOW - 5 * MINUTE }, view(true, NOW - 5 * MINUTE), false, NOW))
      .toBe("in Claude Code, used 5 minutes ago");
  });

  it("does not take a use of the other money from Connect's own time", () => {
    // Connect keeps one time for both kinds of money: a newer use there may have been practice money.
    expect(outsideWhere("Claude Code", { place: "chat", at: NOW - 10 * MINUTE }, view(true, NOW - MINUTE), false, NOW))
      .toBe("in a chat, used 10 minutes ago");
  });

  it("says not connected once its own app is disconnected, and keeps a place in Desktop", () => {
    expect(outsideWhere("Claude Code", { place: "app", at: NOW - 60 * MINUTE }, view(false, null), false, NOW)).toBe("not connected");
    expect(outsideWhere("Claude Code", { place: "chat", at: NOW - MINUTE }, view(false, null), false, NOW)).toBe("in a chat, used a minute ago");
  });

  it("says what Connect knows before any use, and guesses nothing without it", () => {
    expect(outsideWhere("Claude Code", null, view(true, null), false, NOW)).toBe("in Claude Code, not used yet");
    // Connect's time with no use noted for this money was the other money's: no time is named.
    expect(outsideWhere("Claude Code", null, view(true, NOW - MINUTE), false, NOW)).toBe("in Claude Code");
    expect(outsideWhere("Claude Code", null, view(false, null), false, NOW)).toBe("not connected");
    expect(outsideWhere("Claude Code", null, null, false, NOW)).toBeNull();
  });

  it("says not used yet only when the wallet shows no use of this money either", () => {
    // Places are noted from this build on: an agent used before has none, and its money says it was used.
    const zero = { lamports: "0", usdCents: 0 };
    const ten = { lamports: "1340000", usdCents: 10 };
    const agent = (money: Partial<Pick<AgentView, "spent" | "earned" | "held">>): AgentView =>
      ({ id: "agent_2", spent: zero, earned: zero, held: zero, ...money }) as AgentView;
    const none = { buying: [], working: [], approvals: [] };
    for (const used of [agent({ spent: ten }), agent({ earned: ten }), agent({ held: ten })]) {
      expect(outsideWhere("Claude Code", null, view(true, null), walletShowsUse(used, none), NOW)).toBe("in Claude Code");
    }
    const asked = { ...none, approvals: [{ agentId: "agent_2" }] } as unknown as Parameters<typeof walletShowsUse>[1];
    expect(walletShowsUse(agent({}), asked)).toBe(true);
    expect(walletShowsUse(agent({}), { ...none, approvals: [{ agentId: "agent_9" }] } as unknown as Parameters<typeof walletShowsUse>[1])).toBe(false);
    expect(outsideWhere("Claude Code", null, view(true, null), walletShowsUse(agent({}), none), NOW)).toBe("in Claude Code, not used yet");
  });
});
