/**
 * The chat picker's side lists with the timeline switch on, shared by the
 * Core picker (ModelEffortPill) and an outside agent's (OutsideModelPill).
 *
 * A side list opens right beside the row it belongs to: at the menu's edge
 * with a small gap, its checked item (or its first) level with the row. It
 * takes the other side of the menu only when the window has no room there,
 * and shifts only as far as it must to stay inside the window. It is placed
 * from what is drawn (the row, the menu and the list itself), never from
 * estimated row heights, so neither the page zoom nor the list's length can
 * carry it away from its row. Picking in a list leaves the picker open; the
 * pickers close on a click outside them or on Escape.
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { moveFocus } from "../chatKeyboard.js";
import { createPortal } from "react-dom";

/** Space between the menu's edge and its side list. */
export const SIDE_LIST_GAP = 6;
/** Least space between a side list and the window's edge. */
export const SIDE_LIST_MARGIN = 8;

export interface SideListPlacement {
  readonly left: number;
  readonly top: number;
  /** Which side of the menu the list sits on. */
  readonly side: "left" | "right";
}

/**
 * Where a side list goes, in viewport pixels. `anchor` is the centre of the
 * item that should sit level with the row, measured from the list's top. The
 * picker lives at the window's right, so the list prefers the menu's left.
 */
export function placeSideList({ row, menu, list, anchor, viewport, gap = SIDE_LIST_GAP, margin = SIDE_LIST_MARGIN }: {
  readonly row: { readonly top: number; readonly height: number };
  readonly menu: { readonly left: number; readonly right: number };
  readonly list: { readonly width: number; readonly height: number };
  readonly anchor: number;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly gap?: number;
  readonly margin?: number;
}): SideListPlacement {
  const before = menu.left - gap - list.width;
  const after = menu.right + gap;
  let side: "left" | "right" = "left";
  if (before < margin) {
    const fitsAfter = after + list.width <= viewport.width - margin;
    // Neither side holds it whole: the roomier side, shifted as little as possible.
    side = fitsAfter || viewport.width - after > menu.left ? "right" : "left";
  }
  const wanted = side === "left" ? before : after;
  const left = Math.max(margin, Math.min(wanted, viewport.width - margin - list.width));
  const level = row.top + row.height / 2 - anchor;
  const top = Math.max(margin, Math.min(level, viewport.height - margin - list.height));
  return { left, top, side };
}

/**
 * A trigger's own width: its visible items and the gaps between them, plus
 * its padding and border (`frame`). Not its box, which min-width stretches
 * while the picker is open.
 */
export function triggerOwnWidth(items: readonly number[], gap: number, frame: number): number {
  const shown = items.filter(width => width > 0);
  return Math.ceil(shown.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, shown.length - 1) + frame);
}

function setWidth(host: HTMLElement, name: string, value: number): void {
  const text = `${value}px`;
  if (host.style.getPropertyValue(name) !== text) host.style.setProperty(name, text);
}

/**
 * With the switch on, an open picker and its trigger are one width, lined up
 * on both edges: the menu keeps the width its rows need and is never narrower
 * than the trigger, and the trigger stretches to the menu while open, then
 * back (the stylesheet animates min-width on the motion clock). The model
 * pickers use it, and so does the welcome composer's project tab. The wrap
 * carries what is measured: --pick-own-w, the trigger's own width (the
 * menu's floor, and where the stretch starts from), and --pick-open-w, the
 * menu's width.
 *
 * `content` names what the trigger shows (its words): the hook measures when
 * that or `open` changes, never on renders that change neither (the composer
 * renders on every key). Anything else that resizes the trigger or the open
 * menu (a font arriving, a badge, a pick that widens a row) reaches it
 * through a ResizeObserver, after layout.
 */
export function useSharedPickerWidth(enabled: boolean, open: boolean, refs: {
  readonly wrap: { readonly current: HTMLElement | null };
  readonly menu: { readonly current: HTMLElement | null };
  readonly trigger: { readonly current: HTMLElement | null };
}, content: string): void {
  const { wrap, menu, trigger } = refs;
  useLayoutEffect(() => {
    const host = wrap.current;
    const pill = trigger.current;
    if (!enabled || host === null || pill === null) return;
    const place = (): void => {
      const style = getComputedStyle(pill);
      const zoom = rootZoom();
      const items = [...pill.children].map(child => child.getBoundingClientRect().width / zoom);
      const frame = ["paddingLeft", "paddingRight", "borderLeftWidth", "borderRightWidth"] as const;
      setWidth(host, "--pick-own-w", triggerOwnWidth(items, parseFloat(style.columnGap) || 0,
        frame.reduce((sum, key) => sum + (parseFloat(style[key]) || 0), 0)));
      const sheet = menu.current;
      if (open && sheet !== null) setWidth(host, "--pick-open-w", sheet.offsetWidth);
    };
    // Opening needs its target before the first frame; the rest is measured after layout.
    if (open) place();
    const observer = new ResizeObserver(place);
    observer.observe(pill);
    for (const child of pill.children) observer.observe(child);
    if (open && menu.current !== null) observer.observe(menu.current);
    return () => observer.disconnect();
  }, [enabled, open, content, wrap, menu, trigger]);
}

/** The items a side list's arrow keys move between. */
const ITEMS = '[role^="menuitem"]:not(:disabled)';

/** The CSS zoom on <html>: 1 in the app (it zooms the page), smaller in the browser preview. */
export function rootZoom(): number {
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom || "1");
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function anchorItem(list: HTMLElement): HTMLElement | null {
  return list.querySelector<HTMLElement>('[aria-checked="true"]')
    ?? list.querySelector<HTMLElement>('[role^="menuitem"]')
    ?? (list.firstElementChild instanceof HTMLElement ? list.firstElementChild : null);
}

export function SideList({ row, menu, id, label, className, role = "menu", state, focus = false, onLeave, onBack, children }: {
  /** The menu row this list belongs to. */
  readonly row: HTMLElement;
  readonly id: string;
  readonly label: string;
  /** The menu the row sits in. */
  readonly menu: HTMLElement | null;
  readonly className: string;
  readonly role?: "menu" | "group";
  /** The motion system's presence state, for the entrance and exit. */
  readonly state?: string | undefined;
  /** Opened from the keyboard: focus its checked (or first) item once placed. */
  readonly focus?: boolean;
  /** The pointer left the list. */
  readonly onLeave: () => void;
  /** The arrow toward the menu: close the list and go back to its row. */
  readonly onBack: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<SideListPlacement | null>(null);
  // Placed when it opens and when its own size changes (a list that loads), not when a pick
  // moves its check: the list stays under the pointer.
  useLayoutEffect(() => {
    const list = ref.current;
    if (list === null) return undefined;
    const measure = (): void => {
      const zoom = rootZoom();
      const anchor = anchorItem(list);
      // A long list scrolls: bring its anchor into view before measuring it.
      if (anchor !== null && (anchor.offsetTop < list.scrollTop
        || anchor.offsetTop + anchor.offsetHeight > list.scrollTop + list.clientHeight)) {
        list.scrollTop = Math.max(0, anchor.offsetTop - (list.clientHeight - anchor.offsetHeight) / 2);
      }
      const rowBox = row.getBoundingClientRect();
      const menuBox = (menu ?? row).getBoundingClientRect();
      // The list's own size and the anchor's place in it come from layout (offset*), which
      // its entrance transform does not touch: a measure during the entrance stays exact.
      const next = placeSideList({
        row: { top: rowBox.top / zoom, height: rowBox.height / zoom },
        menu: { left: menuBox.left / zoom, right: menuBox.right / zoom },
        list: { width: list.offsetWidth, height: list.offsetHeight },
        anchor: anchor === null ? 0 : list.clientTop + anchor.offsetTop - list.scrollTop + anchor.offsetHeight / 2,
        viewport: { width: window.innerWidth / zoom, height: window.innerHeight / zoom },
      });
      setPlace(current => current !== null && current.side === next.side
        && Math.abs(current.left - next.left) < 0.5 && Math.abs(current.top - next.top) < 0.5 ? current : next);
    };
    measure();
    const resize = new ResizeObserver(() => measure());
    resize.observe(list);
    window.addEventListener("resize", measure);
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [row, menu]);
  const placed = place !== null;
  useLayoutEffect(() => {
    const list = ref.current;
    if (!focus || !placed || !list) return;
    const option = () => list.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]:not(:disabled)') ?? list.querySelector<HTMLElement>(ITEMS);
    const first = option();
    (first ?? list).focus({ preventScroll: true });
    if (first) return;
    // The agent can still be loading its models. Keep the menu reachable while it answers.
    const observer = new MutationObserver(() => {
      if (document.activeElement === list) option()?.focus();
      if (document.activeElement !== list) observer.disconnect();
    });
    observer.observe(list, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [focus, placed]);
  // The arrow that points back at the menu returns to the row.
  const back = place?.side === "right" ? "ArrowLeft" : "ArrowRight";
  return createPortal(
    <div
      ref={ref}
      className={className}
      role={role} id={id} aria-label={label} tabIndex={-1} inert={state === "exiting"}
      data-state={state}
      data-side={place?.side}
      // Measured before it shows: hidden and still (no entrance transform) until placed.
      style={place === null ? { left: 0, top: 0, visibility: "hidden", animation: "none" } : { left: place.left, top: place.top }}
      onMouseLeave={onLeave}
      onKeyDown={event => {
        if (event.key === back) {
          event.preventDefault();
          onBack();
          return;
        }
        moveFocus(event, ref.current, ITEMS);
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
