/**
 * Rollback in the renderer (timeline switch): which of a chat's turns have a
 * checkpoint, the last restore's undo, and the two actions. After a restore
 * or an undo the chat is read again from its agent.
 */
import { useCallback, useEffect, useState } from "react";
import type { CheckpointApi, CheckpointConflict, CheckpointList, CheckpointPreview } from "../../shared/checkpoints.js";
import { forgetTurnMarks } from "./turnMarks.js";
import { forgetAnsweredAsks } from "./components/timeline/askHistory.js";

const EMPTY: CheckpointList = { points: [], undo: null };

function api(): CheckpointApi | undefined {
  const bridge = typeof window === "undefined" ? undefined : (window as { agenc?: Partial<CheckpointApi> }).agenc;
  return bridge?.checkpointList !== undefined ? bridge as CheckpointApi : undefined;
}

export interface CheckpointView {
  readonly turns: ReadonlySet<string>;
  readonly undo: CheckpointList["undo"];
  readonly preview: (turn: string) => Promise<CheckpointPreview>;
  /** Null when it went through, else one sentence. */
  readonly restore: (turn: string, selected?: readonly CheckpointConflict[]) => Promise<string | null>;
  readonly undoRestore: () => Promise<string | null>;
}

export function useCheckpoints(sessionId: string | undefined, enabled: boolean, running: boolean,
  reload: (sessionId: string) => void): CheckpointView | null {
  const [list, setList] = useState<CheckpointList>(EMPTY);
  const [revision, setRevision] = useState(0);
  const bridge = enabled ? api() : undefined;
  useEffect(() => {
    if (bridge === undefined || sessionId === undefined) { setList(EMPTY); return; }
    let live = true;
    // Read again when the chat changes, a turn starts or ends, or after an action.
    void bridge.checkpointList(sessionId).then(next => { if (live) setList(next); }, () => { if (live) setList(EMPTY); });
    return () => { live = false; };
  }, [bridge, sessionId, running, revision]);
  const preview = useCallback((turn: string) => bridge!.checkpointPreview(sessionId!, turn), [bridge, sessionId]);
  const restore = useCallback(async (turn: string, selected?: readonly CheckpointConflict[]) => {
    const result = await bridge!.checkpointRestore(sessionId!, turn, selected);
    setRevision(value => value + 1);
    // The turns that went keep their timing rows in this app's own ledger: they go with them.
    if (result.ok) { forgetTurnMarks(result.sessionId); forgetAnsweredAsks(result.sessionId); reload(result.sessionId); }
    return result.ok ? null : result.message ?? "The restore did not go through.";
  }, [bridge, sessionId, reload]);
  const undoRestore = useCallback(async () => {
    const result = await bridge!.checkpointUndo(sessionId!);
    setRevision(value => value + 1);
    if (result.ok) reload(result.sessionId);
    return result.ok ? null : result.message ?? "The undo did not go through.";
  }, [bridge, sessionId, reload]);
  const turns = new Set(list.points.map(point => point.turn));
  if (bridge === undefined || sessionId === undefined) return null;
  return { turns, undo: list.undo, preview, restore, undoRestore };
}
