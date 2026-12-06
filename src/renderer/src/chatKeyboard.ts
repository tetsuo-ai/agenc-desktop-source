import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

const menuItems = '[role^="menuitem"]:not(:disabled):not([aria-disabled="true"])';

/** Move within a menu or tab list, leaving other keys to the focused control. */
export function moveFocus(event: KeyboardEvent, container: HTMLElement | null, selector: string, horizontal = false): HTMLElement | undefined {
  const previous = horizontal ? "ArrowLeft" : "ArrowUp";
  const next = horizontal ? "ArrowRight" : "ArrowDown";
  if (!container || ![previous, next, "Home", "End"].includes(event.key)) return;
  const items = Array.from(container.querySelectorAll<HTMLElement>(selector));
  if (items.length === 0) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  const index = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : at < 0 ? (event.key === previous ? items.length - 1 : 0)
    : (at + (event.key === next ? 1 : -1) + items.length) % items.length;
  const item = items[index];
  item?.focus();
  return item;
}

export function tabListKeys(event: KeyboardEvent<HTMLElement>): void {
  if ((event.target as HTMLElement).getAttribute("role") !== "tab") return;
  moveFocus(event, event.currentTarget, '[role="tab"]:not(:disabled)', true)?.click();
}

/** Put focus back before native Tab continues from the trigger, even for a menu portalled to body. */
export function leaveMenu(event: KeyboardEvent, trigger: HTMLButtonElement | null, dismiss: () => void): boolean {
  if (event.key !== "Escape" && event.key !== "Tab") return false;
  if (event.key === "Escape") event.preventDefault();
  event.stopPropagation();
  trigger?.focus();
  dismiss();
  return true;
}

export function openMenuOnArrow(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  event.preventDefault();
  event.currentTarget.click();
}

export function useChatMenuButton(enabled: boolean, open: boolean, dismiss: () => void) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (enabled && open && menu) {
      (menu.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)') ?? menu.querySelector<HTMLElement>(menuItems) ?? menu).focus();
    }
  }, [enabled, open]);
  return {
    triggerRef, menuRef,
    triggerProps: enabled ? { "aria-haspopup": "menu" as const, "aria-expanded": open, onKeyDown: open ? undefined : openMenuOnArrow } : {},
    menuProps: enabled ? {
      role: "menu", tabIndex: -1,
      onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
        if (!leaveMenu(event, triggerRef.current, dismiss)) moveFocus(event, event.currentTarget, menuItems);
      },
    } : {},
  };
}

/** A panel opened from its header by keyboard receives focus. A pane opened by the agent leaves focus alone. */
export function usePaneFocus(id: string, first: string, enabled = true): void {
  useLayoutEffect(() => {
    const panel = document.getElementById(id);
    const opener = document.activeElement;
    if (!enabled || !panel || !(opener instanceof HTMLButtonElement) ||
        opener.getAttribute("aria-controls") !== id || !opener.matches(":focus-visible")) return;
    panel.querySelector<HTMLElement>(first)?.focus();
  }, [enabled, first, id]);
}
