/**
 * The keyboard shortcuts sheet. Ctrl+/ (Cmd+/ on macOS) and Settings open it.
 * Escape closes it and focus returns to whatever opened it.
 */
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

import {
  isShortcutSheetClose,
  shortcutSheetGroups,
  type ShortcutContext,
} from "../shortcutCatalog.js";
import { useBrowserSuspension } from "../useBrowserSuspension.js";
import "./shortcut-sheet.css";

function Chords({ chords }: { readonly chords: readonly (readonly string[])[] }): ReactNode {
  return (
    <span className="shortcut-sheet-chords">
      {chords.map((chord, index) => (
        <span className="kbd-combo" key={index}>
          {chord.map((key, keyIndex) => <kbd key={`${key}-${keyIndex}`}>{key}</kbd>)}
        </span>
      ))}
    </span>
  );
}

export function ShortcutSheet({ choices, onClose }: {
  readonly choices: ShortcutContext;
  readonly onClose: () => void;
}): ReactNode {
  useBrowserSuspension(true);
  const dialog = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const groups = shortcutSheetGroups(choices);

  useLayoutEffect(() => {
    const node = dialog.current;
    if (node === null) return undefined;
    const opener = document.activeElement;
    node.showModal();
    const close = (): void => closeRef.current();
    const onKey = (event: KeyboardEvent): void => {
      if (!isShortcutSheetClose(event)) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    const onCancel = (event: Event): void => {
      event.preventDefault();
      close();
    };
    node.addEventListener("keydown", onKey);
    node.addEventListener("cancel", onCancel);
    return () => {
      node.removeEventListener("keydown", onKey);
      node.removeEventListener("cancel", onCancel);
      if (node.open) node.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="dialog shortcut-sheet"
      aria-labelledby="shortcut-sheet-title"
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const inside = event.clientX >= rect.left && event.clientX <= rect.right
          && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (!inside) onClose();
      }}
    >
      <div className="shortcut-sheet-head">
        <h2 id="shortcut-sheet-title">Keyboard shortcuts</h2>
        <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
      </div>
      <div className="shortcut-sheet-body">
        {groups.map((group) => (
          <section key={group.id} className="shortcut-sheet-group" aria-label={group.label}>
            <h3>{group.label}</h3>
            {group.items.map((item) => (
              <div className="shortcut-sheet-row" key={item.id}>
                <div className="shortcut-sheet-text">
                  <div className="shortcut-sheet-name">{item.name}</div>
                  {item.detail !== undefined && <div className="shortcut-sheet-detail">{item.detail}</div>}
                </div>
                <Chords chords={item.chords} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </dialog>,
    document.body,
  );
}
