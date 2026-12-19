/**
 * The drag handle on the sidebar's right edge. It sits beside the sidebar,
 * not inside it, so nothing in the sidebar's own layout moves for it, and it
 * takes no room: its 8px are pulled back by its margins.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import {
  clampSidebarWidth,
  readSidebarWidth,
  saveSidebarWidth,
  sidebarMaxFor,
  sidebarWidthForKey,
  SIDEBAR_MIN_WIDTH,
} from "../sidebarWidth.js";

export interface SidebarResize {
  readonly ref: RefObject<HTMLElement | null>;
  /** Props for the sidebar: none until the user resizes. */
  readonly props: {
    readonly style?: CSSProperties;
    readonly "data-resized"?: true;
    readonly "data-resizing"?: true;
  };
  readonly handle: ReactNode;
}

export function useSidebarResize(hidden: boolean): SidebarResize {
  const ref = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState<number | null>(readSidebarWidth);
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const [measured, setMeasured] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const max = sidebarMaxFor(windowWidth);

  useEffect(() => {
    const onResize = (): void => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // The width on screen, for the handle's value while no width is stored.
  useLayoutEffect(() => {
    const aside = ref.current;
    if (aside === null || hidden) return;
    const read = (): void => {
      // Layout width: the view's opening animation scales the box it draws.
      const now = aside.offsetWidth;
      if (now > 0) setMeasured(now);
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(aside);
    return () => observer.disconnect();
  }, [hidden]);

  const shown = width !== null
    ? Math.min(width, max)
    : clampSidebarWidth(measured ?? SIDEBAR_MIN_WIDTH, max);

  const store = useCallback((next: number | null): void => {
    setWidth(next);
    saveSidebarWidth(next);
  }, []);

  const startDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    const aside = ref.current;
    if (event.button !== 0 || aside === null) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointer = event.pointerId;
    const startX = event.clientX;
    const start = aside.offsetWidth;
    const limit = sidebarMaxFor(window.innerWidth);
    let next: number | null = null;
    let done = false;
    const move = (moved: PointerEvent): void => {
      if (moved.pointerId !== pointer) return;
      // A click, or the first half of a double-click, stores nothing.
      if (next === null && moved.clientX === startX) return;
      next = clampSidebarWidth(start + moved.clientX - startX, limit);
      setWidth(next);
    };
    const end = (): void => {
      if (done) return;
      done = true;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      handle.removeEventListener("lostpointercapture", end);
      document.body.classList.remove("col-resizing");
      setDragging(false);
      if (next !== null) saveSidebarWidth(next);
    };
    try {
      handle.setPointerCapture(pointer);
    } catch {
      // Moves still reach the handle while the pointer is over it.
    }
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
    handle.addEventListener("lostpointercapture", end);
    document.body.classList.add("col-resizing");
    setDragging(true);
  }, []);

  const onKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const next = sidebarWidthForKey(event.key, shown, max);
    if (next === null) return;
    event.preventDefault();
    store(next);
  }, [max, shown, store]);

  const handle = hidden ? null : (
    <div
      className={`sidebar-resize-handle${dragging ? " is-dragging" : ""}`}
      role="separator"
      tabIndex={0}
      aria-label="Resize sidebar"
      aria-orientation="vertical"
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={shown}
      aria-valuetext={`${shown} pixels`}
      title="Drag to resize. Double-click to reset."
      onPointerDown={startDrag}
      onDoubleClick={() => store(null)}
      onKeyDown={onKeyDown}
    />
  );

  return {
    ref,
    props: {
      ...(width === null ? {} : { style: { "--app-sidebar-width": `${width}px` } as CSSProperties, "data-resized": true as const }),
      ...(dragging ? { "data-resizing": true as const } : {}),
    },
    handle,
  };
}
