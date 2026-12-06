/** A box in CSS pixels of the window. */
export interface MenuBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SelectMenuPlacement {
  /** Where the menu's border box goes, in CSS pixels of the window. */
  readonly left: number;
  readonly top: number;
  readonly width: number;
  /** Set when the menu is taller than the room on the side it opens to: it scrolls. */
  readonly maxHeight: number | null;
  /** It opens above its trigger: it did not fit below, and there was more room above. */
  readonly up: boolean;
}

/** How close an open menu comes to the window's edge. */
const EDGE = 8;

/**
 * Where an open Select's menu goes so that all of it shows in the window.
 * `natural` is where the stylesheet lays it out (under its trigger, at its
 * width). It stays there when it fits; when it would run past the bottom of
 * the window and there is more room above the trigger, it opens above, the
 * same gap away. It moves left or right to stay in, and a menu taller than
 * the room it gets scrolls.
 */
export function placeSelectMenu(
  trigger: MenuBox,
  natural: MenuBox,
  viewport: { readonly width: number; readonly height: number },
): SelectMenuPlacement {
  const gap = Math.max(0, natural.top - (trigger.top + trigger.height));
  const below = viewport.height - EDGE - natural.top;
  const above = trigger.top - gap - EDGE;
  const up = natural.height > below && above > below;
  const room = Math.max(0, up ? above : below);
  const height = Math.min(natural.height, room);
  const width = Math.max(0, Math.min(natural.width, viewport.width - 2 * EDGE));
  const left = Math.max(EDGE, Math.min(natural.left, viewport.width - EDGE - width));
  return {
    left,
    top: up ? trigger.top - gap - height : natural.top,
    width,
    maxHeight: height < natural.height ? height : null,
    up,
  };
}

/** The CSS zoom on <html>: 1 in the app (it zooms the page), smaller in the browser preview. */
export function rootZoom(): number {
  const zoom = parseFloat(getComputedStyle(document.documentElement).zoom || "1");
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}
