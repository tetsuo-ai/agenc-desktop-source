import type { PermissionMode, SessionInfo } from "../shared/types.js";

export interface MessageSessionSource {
  limitCore?: import("./messages/conversations.js").MessageGrantPolicy["limitCore"];
  coreReady?(id: string): boolean;
  handingOver?(id: string): boolean;
  revokeCore?(id?: string): void;
  info(id: string): SessionInfo | undefined;
  goal?(id: string): string | undefined;
  display?(id: string, text: string, idlePaused?: boolean): void;
  /** Absent for an idle session. False is an ineligible turn. */
  turn(id: string): string | false | undefined;
}

export type MessageSessionControls = {
  starting?(id: string, owner?: boolean): void;
  holds(id: string): boolean;
  close(id: string): void;
  disconnect(): void;
};
type Bound = { agent: string; identity: string };

/** No renderer, provider or tool supplies a mode or requests a privilege here.
 * A running turn cannot safely lower its own permissions. Only start in Ask.
 * Never restore a previous, more permissive mode when a conversation ends. */
export function messageSessions(core: MessageSessionSource, external?: MessageSessionSource,
    answer?: (info: SessionInfo, prompt: string, signal: AbortSignal) => Promise<string>,
    available: () => boolean = () => true,
    paused?: (sessionId: string, text: string) => void) {
  const held = new Map<string, Bound>();
  let starting: ((id: string, owner?: boolean) => void) | undefined;
  let closeHost: ((id: string) => void) | undefined;

  function inspect(id: string, agent: string, live: boolean): string | undefined {
    const source = agent === "core" ? core : external;
    if (!source || !id || !agent) return;
    const info = source.info(id);
    if (!info || info.sessionId !== id || (info.outsideAgent ?? "core") !== agent ||
        info.permissionMode !== "default" || info.parentThreadId || info.goalRunSession ||
        info.status === "closed" || info.status === "archived") return;
    const turn = source.turn(id);
    if (turn === false || (live && !turn)) return;
    // Core creates a new live session on resume. The conversation and
    // agent IDs survive the switch, the live creation time does not.
    return JSON.stringify([agent, agent === "core" ? id : info.createdAt, info.cwd, info.agentId, info.provider, info.model]);
  }

  function close(id: string) {
    held.delete(id);
    closeHost?.(id);
  }
  function controls(isCore: boolean): MessageSessionControls {
    return {
      starting(id, owner) {
        const grant = held.get(id);
        if (!grant || (grant.agent === "core") === isCore) starting?.(id, owner);
      },
      holds: id => held.has(id),
      close,
      disconnect() {
        for (const [id, entry] of [...held])
          if ((entry.agent === "core") === isCore) close(id);
      },
    };
  }
  return {
    core: controls(true), outside: controls(false), paused,
    limitCore: core.limitCore, coreReady: core.coreReady, handingOver: core.handingOver, revokeCore: core.revokeCore,
    bind(fn: (id: string) => void, onTurn?: (id: string, owner?: boolean) => void) { closeHost = fn; starting = onTurn; },
    turn(id: string, agent: string) {
      return (agent === "core" ? core : external)?.turn(id) || undefined;
    },
    idle(id: string, agent: string) {
      // Core's pinned policy requires a nonempty tool list. Never substitute
      // a normal session or another provider for a tool-free turn.
      if (agent !== "claude-code" || !answer || !external?.display || !available()) return;
      const identity = inspect(id, agent, true);
      const goal = external.goal?.(id);
      if (!identity || !goal) return;
      return {
        goal,
        async reply(prompt: string, signal: AbortSignal) {
          const info = external.info(id);
          if (!info || signal.aborted || identity !== inspect(id, agent, false) || external.turn(id) !== undefined)
            throw new Error("Chat changed.");
          return answer(info, prompt, signal);
        },
        display: (text: string, paused?: boolean) => external.display?.(id, text, paused),
      };
    },
    canGrant(id: string, agent: string) { return !!inspect(id, agent, true); },
    async restrictToAsk(id: string, agent: string): Promise<boolean> {
      const identity = inspect(id, agent, true);
      if (!identity || held.has(id)) return false;
      held.set(id, {agent, identity});
      return true;
    },
    valid(id: string, agent: string) {
      const entry = held.get(id);
      if (!entry || entry.agent !== agent) return false;
      // The inbox may refresh while Core detaches the old runtime. Keep
      // Stop available. No tool can receive until the new identity matches.
      if (agent === "core" && core.handingOver?.(id)) return true;
      return inspect(id, agent, false) === entry.identity;
    },
    stopped(id: string, agent: string) {
      if (held.get(id)?.agent === agent) held.delete(id);
    },
  };
}

export const requiresAsk = (controls: MessageSessionControls | undefined, id: string, mode: PermissionMode) =>
  mode !== "default" && controls?.holds(id) === true;
export const askOnly = { applied: false, summary: "Stop this conversation in Messages before changing permissions." };
