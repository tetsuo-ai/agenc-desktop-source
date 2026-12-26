/**
 * Rollback (timeline switch): the restore control under a person's message,
 * and the undo chip after a restore. The confirm step is the count of paths
 * that change and stay, the list of files and two buttons; nothing else.
 */
import { useEffect, useRef, useState } from "react";
import type { CheckpointConflict, CheckpointFile, CheckpointPreview } from "../../../../shared/checkpoints.js";
import "./restore.css";

const CHANGE_LABEL: Readonly<Record<CheckpointFile["change"], string>> = { restore: "reverted", remove: "removed", add: "back" };

const pathCount = (count: number) => `${count} ${count === 1 ? "path" : "paths"}`;

type Loaded = { readonly state: "loading" } | { readonly state: "ready"; readonly preview: CheckpointPreview } | { readonly state: "busy"; readonly preview: CheckpointPreview };

export function RestoreTurn({ turn, preview, restore }: {
  readonly turn: string;
  readonly preview: (turn: string) => Promise<CheckpointPreview>;
  /** Resolves with a failure sentence, or null when the restore went through. */
  readonly restore: (turn: string, selected: readonly CheckpointConflict[]) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [failure, setFailure] = useState<string | null>(null);
  const [selected, setSelected] = useState<readonly CheckpointConflict[]>([]);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoaded({ state: "loading" });
    setFailure(null);
    setSelected([]);
    void preview(turn).catch((): CheckpointPreview => ({ ok: false, files: [], skipped: [], conversation: false, message: "The checkpoint could not be read." }))
      .then(result => { if (live) setLoaded({ state: "ready", preview: result }); });
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { live = false; document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open, turn, preview]);
  const ready = loaded.state !== "loading" ? loaded.preview : null;
  // A restore writes the listed files and the ticked conflicts; skipped paths and the other conflicts stay.
  const conflicts = ready?.conflicts ?? [];
  const picked = conflicts.filter(file => selected.some(p => p.path === file.path)).length;
  const changing = (ready?.files.length ?? 0) + picked;
  const kept = (ready?.skipped.length ?? 0) + conflicts.length - picked;
  const go = async () => {
    if (ready === null || !ready.ok) return;
    setLoaded({ state: "busy", preview: ready });
    const message = await restore(turn, selected).catch(() => "The restore did not go through.");
    if (message === null) { setOpen(false); return; }
    setFailure(message);
    setLoaded({ state: "ready", preview: ready });
  };
  return <div className="tl-restore" ref={box}>
    <button type="button" className="tl-restore-button" aria-haspopup="dialog" aria-expanded={open}
      aria-label="Restore" title="Restore to here" onClick={() => setOpen(!open)}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M3 8a5 5 0 1 0 1.5-3.6M3 2.5v2.5h2.5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
    </button>
    {open && <div className="tl-restore-pop" role="dialog" aria-label="Restore to before this message">
      {loaded.state === "loading" ? <p className="tl-restore-empty">Loading</p>
        : !ready!.ok ? <p className="tl-restore-empty">{ready!.message}</p>
          : <>
          <p className="tl-restore-warning">Remove this message and all later messages?</p>
          {ready!.undoConversation === false && <p className="tl-restore-empty">Undo can only bring back files.</p>}
          <p className="tl-restore-empty" role="status">{pathCount(changing)} will change · {pathCount(kept)} will be kept</p>
          <div className="tl-restore-scroll"><ul className="tl-restore-files">
            {ready!.files.length === 0 && !ready!.conflicts?.length && <li className="tl-restore-empty">No file changes</li>}
            {ready!.files.map(file => <li key={file.path}>
              <span className="tl-restore-path" title={file.path}>{file.path}</span>
              <span className={`tl-restore-chip ${file.change}`}>{CHANGE_LABEL[file.change]}</span>
            </li>)}
            {ready!.skipped.map(path => <li key={`skip:${path}`}>
              <span className="tl-restore-path" title={path}>{path}</span>
              <span className="tl-restore-chip kept" title="Too large for a checkpoint: left as it is">kept</span>
            </li>)}
          </ul>
          {!!ready!.conflicts?.length && <fieldset className="tl-restore-other" disabled={loaded.state === "busy"}>
            <legend>Other changes · keep unless selected</legend>
            {ready!.conflicts.map(file => <label key={file.path}>
              <input type="checkbox" checked={selected.some(p => p.path === file.path)}
                onChange={e => setSelected(e.target.checked ? [...selected, file] : selected.filter(p => p.path !== file.path))} />
              <span className="tl-restore-path" title={file.path}>{file.path}</span>
              <span className="tl-restore-chip">{selected.some(p => p.path === file.path) ? CHANGE_LABEL[file.change] : "kept"}</span>
            </label>)}
          </fieldset>}</div></>}
      {failure !== null && <p className="tl-restore-failure" role="alert">{failure}</p>}
      <div className="tl-restore-actions">
        <button type="button" className="tl-restore-cancel" onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="tl-restore-go" disabled={ready === null || !ready.ok || loaded.state === "busy"} onClick={() => void go()}>Restore</button>
      </div>
    </div>}
  </div>;
}

/** After a restore: one chip with the undo, until the next message. */
export function RestoreUndo({ undo, conversation }: { readonly conversation: boolean; readonly undo: () => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return <div className="tl-restore-undo" role="status">
    <span className="tl-restore-chip done">restored</span>
    <button type="button" disabled={busy} onClick={() => {
      setBusy(true);
      void undo().catch(() => "The undo did not go through.").then(message => { setBusy(false); setFailure(message); });
    }}>{conversation ? "Undo" : "Undo file changes"}</button>
    {failure !== null && <span className="tl-restore-failure" role="alert">{failure}</span>}
  </div>;
}
