/**
 * The browser panel is a native view: it paints over every renderer layer,
 * whatever its z-index. A card, prompt, dialog or menu that reaches into the
 * panel's rect would be cut off behind the page. While one does, the page
 * steps aside (main shows a still of it in its place), and comes back when
 * the last one is gone.
 */

/** Everything that floats above the window and may reach the right panel. */
export const FLOATING_OVERLAYS = [
  ".market-toast",
  ".perm-sheet",
  ".perm-request",
  "dialog[open]",
  "[role=\"dialog\"]",
  "[role=\"alertdialog\"]",
  "[role=\"menu\"]",
  "[role=\"listbox\"]",
  ".dialog",
  ".modal-backdrop",
  ".select-menu",
  ".session-menu",
  ".cwd-menu",
  ".ws-menu",
  ".add-menu",
  ".mp-panel",
  ".composer-mention-menu",
  ".git-rail-sheet",
  ".git-hover-card",
  ".git-ci-pop",
  "[data-over-native]",
].join(", ");

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** True when two boxes share at least one pixel of area. */
export function boxesOverlap(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Whether any floating overlay reaches into the page's rect. The browser
 * pane's own parts (inside `owner`) never count: they sit beside the page.
 */
export function overlayCoversPage(root: ParentNode, page: Box, owner: Element | null): boolean {
  if (page.right - page.left <= 0 || page.bottom - page.top <= 0) return false;
  for (const element of root.querySelectorAll(FLOATING_OVERLAYS)) {
    if (owner !== null && owner.contains(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (boxesOverlap(rect, page)) return true;
  }
  return false;
}

/**
 * Watches the document and holds a browser cover while an overlay reaches
 * the page. Checks run at most once per frame. Returns a stop function.
 */
export function watchNativeOverlays(
  page: () => Element | null,
  owner: () => Element | null,
  acquire: () => () => void,
): () => void {
  let release: (() => void) | null = null;
  let frame = 0;
  const check = (): void => {
    frame = 0;
    const node = page();
    const covered = node !== null && overlayCoversPage(document, node.getBoundingClientRect(), owner());
    if (covered && release === null) release = acquire();
    if (!covered && release !== null) {
      release();
      release = null;
    }
  };
  const schedule = (): void => {
    if (frame === 0) frame = window.requestAnimationFrame(check);
  };
  const observer = new MutationObserver(schedule);
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "open", "role", "hidden"] });
  window.addEventListener("resize", schedule);
  // Composer-anchored cards move with layout; a slow tick catches moves
  // that change no attribute.
  const timer = window.setInterval(schedule, 400);
  schedule();
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", schedule);
    window.clearInterval(timer);
    if (frame !== 0) window.cancelAnimationFrame(frame);
    release?.();
    release = null;
  };
}
