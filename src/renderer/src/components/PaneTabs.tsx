import { useLayoutEffect, useMemo, useRef } from "react";
import { tabListKeys } from "../chatKeyboard.js";

/** For each label another tab also shows, a name with its position; null for a unique label. */
export function repeatedTabNames(labels: readonly string[]): (string | null)[] {
  // Compared as the page shows them: runs of white space read as one, but non-breaking spaces do not collapse.
  const asShown = (label: string) => label.replace(/[\t\n\f\r ]+/g, " ").replace(/^ | $/g, "").replaceAll("\u00a0", " ");
  const shown = labels.map(asShown);
  const counts = new Map<string, number>();
  for (const text of shown) counts.set(text, (counts.get(text) ?? 0) + 1);
  return shown.map((text, index) => {
    if (counts.get(text) === 1) return null;
    const position = ` (tab ${index + 1})`;
    let name = `${labels[index]}${position}`;
    // Another tab's own label can already read like that.
    while (counts.has(asShown(name))) name += position;
    return name;
  });
}

/** A page and its close button are separate actions. Only the current pair is in the Tab order. */
export function PaneTabs({ kind, tabs, active, select, close }: {
  kind: "browser" | "terminal";
  tabs: readonly { id: string; label: string }[];
  active: string | null;
  select: (id: string) => void;
  close: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const closing = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (closing.current === null || tabs.some(tab => tab.id === closing.current)) return;
    closing.current = null;
    if (document.activeElement === document.body) list.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus();
  }, [tabs, active]);

  function closeTab(id: string) {
    if (!id) return;
    closing.current = id;
    close(id);
  }
  const names = useMemo(() => repeatedTabNames(tabs.map(tab => tab.label)), [tabs]);
  return <div className="pane-tab-list" role="tablist" aria-label={kind === "browser" ? "Browser tabs" : "Terminals"} ref={list} onKeyDown={tabListKeys}>
    {tabs.map((tab, index) => {
      const selected = active ? tab.id === active : index === 0;
      const repeated = names[index];
      return <div key={tab.id} role="presentation" className={`${kind}-tab${selected ? " active" : ""}`}>
        <button type="button" role="tab" className={`${kind}-tab-title`} aria-selected={selected} title={tab.label}
          aria-label={repeated ?? undefined}
          aria-controls={kind === "browser" ? "browser-page" : `terminal-page-${tab.id}`} tabIndex={selected ? 0 : -1}
          onClick={() => { if (tab.id) select(tab.id); }}
          onKeyDown={event => { if (event.key === "Delete" && !event.repeat) { event.preventDefault(); closeTab(tab.id); } }}>
          {tab.label}
        </button>
        <button type="button" className="browser-tab-x" title={`Close ${tab.label}`} aria-label={`Close ${repeated ?? tab.label}`}
          tabIndex={selected ? 0 : -1} disabled={!tab.id} onClick={() => closeTab(tab.id)}>
          <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden="true">
            <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </div>;
    })}
  </div>;
}
