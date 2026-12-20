import { Fragment, useEffect, useState, type ReactNode } from "react";

import { isShortcutSheetKey, shortcutGroups, type Chords } from "../keyboardShortcuts.js";
import type { AppSettings } from "../settings.js";
import { visibleOverlay } from "../typeToComposer.js";
import { ChatDialog } from "./ModalOverlay.js";
import "./shortcut-sheet.css";

export function ShortcutKeys({ chords }: { chords: Chords }): ReactNode {
  return (
    <span className="shortcut-keys">
      {chords.map((keys, index) => (
        <Fragment key={index}>
          {index > 0 && <span>or</span>}
          <span className="kbd-combo" aria-label={keys.join("+")}>
            {keys.map((key, i) => <kbd key={i}>{key}</kbd>)}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function ShortcutSheet({ settings, onClose }: { settings: AppSettings; onClose: () => void }): ReactNode {
  const groups = shortcutGroups(settings, window.agenc.platform);
  return (
    <ChatDialog label="Keyboard shortcuts" className="shortcut-sheet" onClose={onClose}>
      <div className="shortcut-sheet-content" onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          // Keep the chat, menus and Settings underneath the dialog from handling its keys.
          event.stopPropagation();
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onClose();
          }
        }}>
        <header>
          <h2>Keyboard shortcuts</h2>
          <button type="button" className="btn-secondary" aria-label="Close keyboard shortcuts" onClick={onClose}>Close</button>
        </header>
        <div className="shortcut-sheet-list" tabIndex={0} role="region" aria-label="Shortcut groups">
          <div className="shortcut-sheet-columns">
            {groups.map(group => (
              <section key={group.title}>
                <h3>{group.title}</h3>
                <dl>
                  {group.shortcuts.map(({ name, chords }) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd><ShortcutKeys chords={chords} /></dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      </div>
    </ChatDialog>
  );
}

/** Settings replaces the main view. Only the mounted view owns a listener and a dialog. */
export function useShortcutSheet(settings: AppSettings) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!isShortcutSheetKey(event, window.agenc.platform) || visibleOverlay()) return;
      event.preventDefault();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return {
    show: () => setOpen(true),
    sheet: open && <ShortcutSheet settings={settings} onClose={() => setOpen(false)} />,
  };
}

export function AppShortcuts({ settings }: { settings: AppSettings }): ReactNode {
  return useShortcutSheet(settings).sheet;
}
