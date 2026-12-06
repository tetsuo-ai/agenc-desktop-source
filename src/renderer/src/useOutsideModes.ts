import { useCallback, useEffect, useRef, useState } from "react";
import { NO_OUTSIDE_MODES, type OutsideChatModes } from "../../shared/outsideAgents.js";

export interface OutsideModesControl {
  /** The agent's own modes and the one in use; null until the agent answered. */
  readonly modes: OutsideChatModes | null;
  /** Asks the agent again (the "+" menu opening). */
  readonly refresh: () => void;
  /** Picks one of its modes by id (null: its usual way). Resolves with what went wrong, or null. */
  readonly pick: (id: string | null) => Promise<string | null>;
}

/**
 * An outside chat's own modes (Claude Code's plan mode, Codex's presets, an
 * ACP agent's session modes), asked of the agent through the host when the
 * chat opens and again on `refresh`. No chat (null): nothing is asked.
 */
export function useOutsideModes(sessionId: string | null): OutsideModesControl {
  const [answer, setAnswer] = useState<{ readonly sessionId: string; readonly modes: OutsideChatModes } | null>(null);
  const asked = useRef(0);
  const load = useCallback((id: string): void => {
    const seq = ++asked.current;
    const settle = (modes: OutsideChatModes): void => { if (seq === asked.current) setAnswer({ sessionId: id, modes }); };
    void window.agenc.outsideChatModes(id).then(result => settle(result?.ok === true ? result.modes : NO_OUTSIDE_MODES),
      () => settle(NO_OUTSIDE_MODES));
  }, []);
  useEffect(() => {
    if (sessionId !== null) load(sessionId);
  }, [sessionId, load]);
  const refresh = useCallback(() => {
    if (sessionId !== null) load(sessionId);
  }, [sessionId, load]);
  const pick = useCallback(async (id: string | null): Promise<string | null> => {
    if (sessionId === null) return null;
    // The check moves at once; the agent's own answer follows.
    setAnswer(current => current?.sessionId === sessionId ? { sessionId, modes: { ...current.modes, current: id } } : current);
    let problem: string | null;
    try {
      const result = await window.agenc.outsideChatMode(sessionId, id);
      problem = result.ok ? null : result.message;
    } catch {
      problem = "The mode could not be changed.";
    }
    load(sessionId);
    return problem;
  }, [sessionId, load]);
  return { modes: answer?.sessionId === sessionId ? answer.modes : null, refresh, pick };
}
