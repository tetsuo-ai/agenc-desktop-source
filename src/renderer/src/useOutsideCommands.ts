import { useEffect, useState } from "react";
import type { OutsideCommand } from "../../shared/outsideAgents.js";

/**
 * An outside chat's own agent commands for the composer's "/", asked of the host for the open chat only: when it
 * opens, and again when the chat's state says the agent listed other commands (`commandsSeq`). Null with no chat,
 * or until the agent listed them. While a changed list is on its way, the chat keeps its last one.
 */
export function useOutsideCommands(sessionId: string | null, seq: number | undefined): readonly OutsideCommand[] | null {
  const [answer, setAnswer] = useState<{ readonly sessionId: string; readonly commands: readonly OutsideCommand[] | null } | null>(null);
  const listed = sessionId !== null && seq !== undefined;
  useEffect(() => {
    if (!listed || sessionId === null || typeof window.agenc?.outsideChatCommands !== "function") return;
    let live = true;
    void window.agenc.outsideChatCommands(sessionId).then(
      commands => { if (live) setAnswer({ sessionId, commands: Array.isArray(commands) ? commands : null }); },
      () => { if (live) setAnswer({ sessionId, commands: null }); },
    );
    return () => { live = false; };
  }, [listed, sessionId, seq]);
  return listed && answer?.sessionId === sessionId ? answer.commands : null;
}
