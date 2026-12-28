import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";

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

/**
 * Formats an action's displayed key combinations as plain text: keys within a
 * chord joined with "+", and alternative chords kept in their displayed order
 * and separated with " or " (the same word the sheet shows between them).
 */
export function formatShortcutPlainText(chords: Chords): string {
  return chords.map(keys => keys.join("+")).join(" or ");
}

export type ShortcutCopyResult = "copied" | "failed";

/**
 * Copies an action's key combination as plain text through the given clipboard
 * writer. Resolves "copied" on success and "failed" when the writer rejects or
 * throws; it never rejects and never triggers the shortcut itself.
 */
export async function copyShortcutPlainText(
  chords: Chords,
  write: (text: string) => Promise<void>,
): Promise<ShortcutCopyResult> {
  try {
    await write(formatShortcutPlainText(chords));
    return "copied";
  } catch {
    return "failed";
  }
}

/** Per-action control that copies the displayed key combination as plain text. */
export function ShortcutCopyButton({ name, chords, write }: {
  name: string;
  chords: Chords;
  write?: (text: string) => Promise<void>;
}): ReactNode {
  const [result, setResult] = useState<ShortcutCopyResult | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const onClick = (event: MouseEvent<HTMLButtonElement>): void => {
    // Copying must not activate anything underneath or close the sheet.
    event.preventDefault();
    event.stopPropagation();
    const writer = write ?? ((text: string) => window.agenc.clipboardWrite(text));
    void copyShortcutPlainText(chords, writer).then(outcome => {
      setResult(outcome);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setResult(null), 1500);
    });
  };
  const label = result === "copied" ? "Copied" : result === "failed" ? "Copy failed" : "Copy";
  return (
    <button type="button" className="shortcut-copy" aria-label={`Copy shortcut for ${name}`}
      title={`Copy ${formatShortcutPlainText(chords)}`} onClick={onClick}>
      {label}
    </button>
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
                      <dd><ShortcutKeys chords={chords} /><ShortcutCopyButton name={name} chords={chords} /></dd>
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
