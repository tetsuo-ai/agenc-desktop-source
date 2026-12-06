import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { timelineEnabled } from "../timeline.js";

/** Presentation only: the parent retains all permission authority. */
export function PermissionSelector({ label, value, options, onPick, toneClass, name = "Permissions" }: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onPick: (value: string) => void;
  readonly toneClass?: string;
  /** What the control is called for screen readers: its menu, and before the label on its trigger. */
  readonly name?: string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const menuId = useId();

  useLayoutEffect(() => {
    const node = labelRef.current;
    if (node === null) return;
    const measure = (): void => {
      rootRef.current?.style.setProperty("--permission-rest-width", `${Math.ceil(node.getBoundingClientRect().width) + 20}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [label]);

  useEffect(() => {
    if (!open) return;
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]");
      const selected = options.findIndex(option => option.value === value);
      items?.[Math.max(0, selected)]?.focus();
    }
    const outside = (event: PointerEvent): void => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, options, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const direction = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.target === triggerRef.current && direction !== 0) {
      event.preventDefault();
      if (!open) { focusOnOpen.current = true; setOpen(true); }
      else menuRef.current?.querySelector<HTMLButtonElement>("[aria-checked=true]")?.focus();
      return;
    }
    if (!open || !menuRef.current?.contains(event.target as Node)) return;
    const items = [...menuRef.current.querySelectorAll<HTMLButtonElement>("[role=menuitemradio]")];
    if (items.length === 0 || (direction === 0 && event.key !== "Home" && event.key !== "End")) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + direction + items.length) % items.length;
    items[next]?.focus();
  };

  return (
    <div className={`composer-permission ${open ? "is-open" : ""}`} ref={rootRef}
      onKeyDown={onKeyDown}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <button ref={triggerRef} type="button" className={`composer-chip permission-trigger ${toneClass ?? ""}`}
        aria-label={timelineEnabled() ? `${name}, ${label}` : undefined}
        aria-haspopup="menu" aria-expanded={open} aria-controls={menuId}
        onClick={event => { focusOnOpen.current = event.detail === 0; setOpen(current => !current); }}>
        <span key={label} ref={labelRef} className="chip-label">{label}</span>
      </button>
      <div id={menuId} ref={menuRef} className="permission-menu" role="menu" aria-label={name}
        aria-hidden={!open} inert={!open}>
        <span className="permission-menu-surface" aria-hidden="true" />
        <div className="permission-options">
          {options.map(option => (
            <button key={option.value} type="button" role="menuitemradio" tabIndex={-1}
              aria-checked={value === option.value} onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                onPick(option.value);
              }}>{option.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}
