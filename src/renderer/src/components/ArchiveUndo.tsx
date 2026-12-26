import { useCallback, useEffect, useMemo, useState } from "react";

import type { SessionMeta, SessionMetaMap } from "../sessionMeta.js";

type ChangeMeta = (id: string, patch: SessionMeta) => void;

// The countdown belongs to the archive action. Moving the line between the
// sidebar and the collapsed layout remounts the control, preserving time left.
function archiveCountdown(expire: () => void) {
  let remaining = 6000;
  return () => {
    const started = performance.now();
    const timer = window.setTimeout(expire, remaining);
    return () => {
      window.clearTimeout(timer);
      remaining -= performance.now() - started;
    };
  };
}

type PendingUndo = { id: string; resume: ReturnType<typeof archiveCountdown> };

/** Both session menus share one undo. Internal moves between agents also archive
 * sessions, but those changes do not come from a menu and cannot be undone here. */
export function useArchiveUndo(meta: SessionMetaMap, change: ChangeMeta) {
  const [last, setLast] = useState<PendingUndo | null>(null);
  const dismiss = useCallback((id: string) => {
    setLast(current => current?.id === id ? null : current);
  }, []);
  const changeFromMenu = useCallback<ChangeMeta>((id, patch) => {
    change(id, patch);
    if (patch.archived === true) setLast({ id, resume: archiveCountdown(() => dismiss(id)) });
    if (patch.archived === false) dismiss(id);
  }, [change, dismiss]);

  const pending = last && meta[last.id]?.archived && !meta[last.id]?.deleted ? last : null;
  // Keep the live region mounted so its first message is announced too.
  const notice = useMemo(() => (
    <div className="archive-status" role="status" aria-live="polite" aria-atomic="true">
      {pending && <ArchiveUndo key={pending.id} pending={pending} change={changeFromMenu} dismiss={dismiss} />}
    </div>
  ), [pending, changeFromMenu, dismiss]);
  return { changeFromMenu, notice };
}

function ArchiveUndo({ pending, change, dismiss }: { pending: PendingUndo; change: ChangeMeta; dismiss: (id: string) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  useEffect(() => {
    if (!paused) return pending.resume();
  }, [pending, paused]);

  return (
    <div
      className="archive-undo"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      <span>Chat archived</span>
      {/* Only undo the archive flag. The session keeps its original position and any newer edits. */}
      <button type="button" className="archive-undo-button" onClick={() => {
        change(pending.id, { archived: false });
        // This button goes with its line. Go on from the row that is back.
        window.requestAnimationFrame(() => document.querySelector(`[data-session-id="${CSS.escape(pending.id)}"]`)
          ?.querySelector<HTMLElement>(".session-item-main")?.focus());
      }}>Undo</button>
      {/* Closes the line only; the chat stays archived. Unmounting clears the countdown. */}
      <button type="button" aria-label="Dismiss archive notice" onClick={(event) => {
        // The Archived section can be far down the list: a mouse click (detail > 0) leaves the list where it is.
        const preventScroll = event.detail > 0;
        dismiss(pending.id);
        // The row stays archived. Go on from where it went, or from what stands in for that.
        window.requestAnimationFrame(() => [".archived-toggle", ".activity-button", ".sidebar-reveal"]
          .map(selector => document.querySelector<HTMLElement>(selector))
          .find(control => control && !control.closest("[inert]"))?.focus({ preventScroll }));
      }}>Dismiss</button>
    </div>
  );
}
