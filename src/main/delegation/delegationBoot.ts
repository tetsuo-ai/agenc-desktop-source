/**
 * Builds the delegation host from the app's real parts. Only called with
 * AGENC_DESKTOP_TIMELINE=1; outside agents as children also need
 * AGENC_DESKTOP_OUTSIDE_AGENTS=1 (else only AgenC can be handed a job).
 */

import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { BrowserWindow, ipcMain, type IpcMainInvokeEvent } from "electron";
import type { DaemonBridge } from "../daemon.js";
import type { MarketHost } from "../market/marketHost.js";
import type { OutsideChatHost } from "../outsideAgents/chat/chatHost.js";
import { detectHarness } from "../outsideAgents/harnesses.js";
import { spawnPathEnv } from "../daemon/cli.js";
import type { IpcEvent, PromptAdmission, UsageInfo } from "../../shared/types.js";
import { delegateAgentLabel, type DelegateAgent, type DelegationSpend, type PayerBudget } from "../../shared/delegation.js";
import type { WalletOverview } from "../../vendor/agenc-wallet/types.js";
import { DelegationHost, type ChildRunner } from "./delegationHost.js";
import { JobWorktrees } from "./jobWorktree.js";
import { setDelegationHost, tapEvent } from "./eventTap.js";

/** Where job worktrees live: a sibling of Desktop's own folder ("AgenC" -> "AgenC-jobs"). */
export function jobsFolder(userDataPath: string): string {
  return join(dirname(userDataPath), `${basename(userDataPath)}-jobs`);
}

export function delegationEnabled(): boolean {
  return process.env.AGENC_DESKTOP_TIMELINE === "1";
}

/** A UsageInfo's cost as a job's spend. A cost nobody reported stays "missing". */
export function spendOf(usage: UsageInfo | null): DelegationSpend {
  if (usage === null || usage.costKnown !== true) return { usd: 0, mark: "missing" };
  return { usd: usage.costUsd, mark: usage.costEstimated === true ? "estimated" : "reported" };
}

function admitted(admission: PromptAdmission): { operationId: string; clientMessageId: string } {
  if (!admission.accepted) throw new Error(admission.message ?? "The child chat did not take the job.");
  return { operationId: admission.operationId, clientMessageId: admission.clientMessageId };
}

export function createChildRunner(parts: { readonly bridge: DaemonBridge; readonly outside: OutsideChatHost | null }): ChildRunner {
  const { bridge, outside } = parts;
  return {
    async unavailable(agent: DelegateAgent) {
      if (agent === "agenc") return bridge.snapshot.status === "connected" ? null : "AgenC is not running right now.";
      if (outside === null) return "The person's own agents are not switched on in this Desktop.";
      const found = await detectHarness(agent, spawnPathEnv());
      return found.installed ? null : `${delegateAgentLabel(agent)} is not installed on this computer.`;
    },
    async create(agent, cwd, model) {
      if (agent === "agenc") {
        const session = await bridge.createSession({ cwd, ...(model !== undefined ? { model } : {}) });
        return session.sessionId;
      }
      if (outside === null) throw new Error("The person's own agents are not switched on in this Desktop.");
      const session = outside.create({ harness: agent, cwd });
      if (model !== undefined) {
        const picked = outside.pick(session.sessionId, { model, effort: null });
        if (!picked.ok) { await outside.remove(session.sessionId); throw new Error(picked.message); }
      }
      return session.sessionId;
    },
    async prompt(sessionId, text) {
      const request = { sessionId, content: text, operationId: randomUUID(), clientMessageId: randomUUID() };
      if (outside?.owns(sessionId)) return admitted(await outside.prompt(request));
      return admitted(bridge.prompt(request));
    },
    async cancel(sessionId, operationId) {
      if (outside?.owns(sessionId)) { await outside.cancel({ sessionId, operationId }); return; }
      await bridge.cancelTurn({ sessionId, operationId });
    },
    async spend(sessionId) {
      if (outside?.owns(sessionId)) return spendOf(outside.usage(sessionId));
      return spendOf(await bridge.usage(sessionId));
    },
  };
}

/**
 * The paying agent: the Market agent a chat in this folder acts as, and its
 * daily budget. Read here with the owner connection, on the host side only:
 * no tool reaches this.
 */
export function payerReader(market: MarketHost): (cwd: string) => Promise<PayerBudget> {
  return async cwd => {
    const { agentId } = await market.agentConnection(cwd);
    const overview = await market.call("overview", {});
    if (!overview.ok) throw new Error(overview.error.message);
    const view = overview.result as WalletOverview;
    const agent = view.agents.find(item => item.id === agentId);
    if (agent === undefined) throw new Error("Market does not know this chat's agent.");
    return { agentId, name: agent.name, budgetCents: agent.budgetCents, practice: view.network === "sandbox" || view.network === "localnet" };
  };
}

export function createDelegationHost(parts: {
  readonly bridge: DaemonBridge;
  readonly outside: OutsideChatHost | null;
  readonly marketHost: MarketHost;
  readonly userDataPath: string;
  readonly isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
}): DelegationHost {
  const push = (raw: IpcEvent): void => {
    const event = tapEvent(raw);
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send("agenc:event", event);
    }
  };
  const host = new DelegationHost({
    runner: createChildRunner(parts),
    // Next to Desktop's own folder, never inside it: outside agents are walled off from that folder (and its wallet).
    worktrees: new JobWorktrees({ storageDirectory: jobsFolder(parts.userDataPath), env: spawnPathEnv() }),
    payer: payerReader(parts.marketHost),
    // Only Core chats carry the delegation tools, so only their turns hold job asks.
    activeTurn: sessionId => parts.outside?.owns(sessionId) ? null : parts.bridge.activeTurnOf(sessionId),
    push,
    storePath: join(parts.userDataPath, "delegations.json"),
    log: line => console.warn(line),
  });
  setDelegationHost(host);
  const trusted = (event: IpcMainInvokeEvent): boolean =>
    parts.isTrustedSender(event) && event.senderFrame !== null && event.senderFrame === event.sender.mainFrame;
  const id = (value: unknown): string => {
    if (typeof value !== "string" || !/^job_[a-z0-9]{1,40}$/.test(value)) throw new Error("Not a job id.");
    return value;
  };
  ipcMain.handle("agenc:delegationJobs", event => trusted(event) ? host.list() : []);
  ipcMain.handle("agenc:delegationCancel", async (event, jobId: unknown) => {
    if (!trusted(event)) return { ok: false, message: "Not allowed." };
    const job = await host.cancel(id(jobId));
    return job === null ? { ok: false, message: "This job is gone." } : { ok: true };
  });
  ipcMain.handle("agenc:delegationBringIn", (event, jobId: unknown) =>
    trusted(event) ? host.bringIn(id(jobId)) : { ok: false, message: "Not allowed." });
  ipcMain.handle("agenc:delegationDiscard", (event, jobId: unknown) =>
    trusted(event) ? host.discard(id(jobId)) : { ok: false, message: "Not allowed." });
  return host;
}
