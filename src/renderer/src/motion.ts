/**
 * AgenC Desktop's motion system (AGENC_DESKTOP_TIMELINE=1).
 *
 * One set of durations, curves and distances lives in motion.css (loaded by
 * index.tsx) as CSS
 * variables under `:root.tl-motion`. This module switches that class on,
 * reads the same numbers for script-driven motion, and holds the small hooks
 * the chat, menus and lists share. With the switch off nothing here runs and
 * no class is set, so every older rule applies as before.
 */
import { createElement, useEffect, useRef, useState, type ReactNode } from "react";


/** The class on <html> that turns the motion rules on. */
export const MOTION_CLASS = "tl-motion";
/** The class on <html> that turns the chat's look on (src/renderer/src/look/). */
export const LOOK_CLASS = "tl-look";

/** The shared clock, mirrored from motion.css for code that animates. */
export const MOTION = {
  /** Hover, press, small fades. */
  quick: 120,
  /** Menus, popovers, phrase handoffs. */
  short: 180,
  /** Cards, folds, panels. */
  medium: 260,
  /** New words settling from faint to full ink. */
  text: 560,
  /** Bursts closer together than this share one fade. */
  textGroup: 90,
  /** Follow-scroll time constant: about 95% of a jump in three of these. */
  follow: 70,
  easeOut: "cubic-bezier(0.16, 1, 0.3, 1)",
  easeInOut: "cubic-bezier(0.65, 0, 0.35, 1)",
  easeExit: "cubic-bezier(0.4, 0, 1, 1)",
} as const;

/** The same answer as timelineEnabled(), without pulling the timeline into every importer. */
export function motionEnabled(): boolean {
  if (typeof window === "undefined") return false;
  return (window as { agenc?: { timeline?: boolean } }).agenc?.timeline === true;
}

export function reducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Sets the root class once the app knows the switch (the preload or dev mock decides it). */
export function useMotionRoot(): void {
  useEffect(() => {
    if (!motionEnabled() || typeof document === "undefined") return undefined;
    const root = document.documentElement;
    root.classList.add(MOTION_CLASS, LOOK_CLASS);
    return () => root.classList.remove(MOTION_CLASS, LOOK_CLASS);
  }, []);
}

/** Live view of the reduced-motion preference. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(reducedMotion);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = (): void => setReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);
  return reduced;
}

export type PresenceState = "entering" | "open" | "exiting";

/**
 * Keeps a surface mounted while it plays its exit. `open` flips at once to
 * "entering" (the CSS entrance runs) and then "open"; closing reports
 * "exiting" for `exitMs`, then unmounts. Reduced motion or the switch off
 * unmount at once.
 */
export function usePresence(open: boolean, exitMs: number = MOTION.short): { mounted: boolean; state: PresenceState } {
  const [mounted, setMounted] = useState(open);
  const [state, setState] = useState<PresenceState>(open ? "open" : "exiting");
  useEffect(() => {
    if (open) {
      setMounted(true);
      setState("entering");
      const frame = window.requestAnimationFrame(() => setState("open"));
      return () => window.cancelAnimationFrame(frame);
    }
    if (!motionEnabled() || reducedMotion()) {
      setMounted(false);
      return undefined;
    }
    setState("exiting");
    const timer = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs]);
  return { mounted: mounted || open, state: open && state === "exiting" ? "entering" : state };
}

/**
 * Fold and unfold through the content's real height. The body stays
 * mounted while it closes so its height and opacity can run down together.
 * With the switch off it is exactly `open && children`.
 */
export function Collapse({ open, children, className }: {
  readonly open: boolean;
  readonly children: ReactNode;
  readonly className?: string;
}): ReactNode {
  const enabled = motionEnabled();
  const { mounted, state } = usePresence(open, MOTION.medium);
  if (!enabled) return open ? children : null;
  if (!mounted) return null;
  return createElement("div", {
    className: `m-collapse${className !== undefined ? ` ${className}` : ""}`,
    "data-state": state === "open" && open ? "open" : state === "exiting" ? "closed" : "entering",
    "aria-hidden": open ? undefined : true,
    inert: !open,
  }, createElement("div", { className: "m-collapse-inner" }, children));
}

/**
 * Where a live answer may reveal up to on this frame. Bursts flow in over a
 * few frames instead of landing in one, the reveal stops only at word ends
 * so a word never appears cut in two, and it never trails the model by more
 * than a long paragraph. `waitedMs` is how long the text has sat still: a
 * half-written last word shows after a short wait.
 */
export function nextWordReveal(shown: number, text: string, dtMs: number, waitedMs: number): number {
  const target = text.length;
  if (shown >= target) return target;
  const backlog = target - shown;
  const share = 1 - Math.exp(-Math.max(1, dtMs) / 55);
  let next = Math.min(target, shown + Math.max(3, Math.ceil(backlog * share), backlog - 900));
  // Carry on to the end of the word we landed in.
  while (next < target && !/\s/.test(text[next]!)) next++;
  if (next >= target) {
    // The tail may be a word still being written: hold it back briefly.
    const lastSpace = Math.max(text.lastIndexOf(" ", target - 1), text.lastIndexOf("\n", target - 1));
    if (lastSpace + 1 > shown && waitedMs < 140 && lastSpace + 1 < target) return lastSpace + 1;
    return target;
  }
  return next;
}

/** Where a word-end reveal of `text` stops: before a half-written last word. */
export function wordEnd(text: string): number {
  if (text.length === 0 || /\s/.test(text[text.length - 1]!)) return text.length;
  const lastSpace = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n"));
  return lastSpace < 0 ? 0 : lastSpace + 1;
}

/** A burst: this much text at once after a pause is paced over a few frames. */
const BURST_CHARS = 160;
const BURST_GAP_MS = 60;

/**
 * The text a live message shows right now. A steady stream shows as it
 * arrives, cut back to the last whole word (computed during render, so it
 * costs no extra commit); a half-written word shows after a short wait. A
 * burst (a lot of text after a pause) flows in over a few frames at word
 * ends. Not live, reduced motion, or rewritten text: the whole thing.
 */
export function useWordReveal(target: string, live: boolean): string {
  const [paced, setPaced] = useState<string | null>(null);
  const [, flush] = useState(0);
  const lastArrival = useRef(0);
  const shownRef = useRef(target);
  const reduced = live && reducedMotion();
  let shown: string;
  if (!live || reduced) shown = target;
  else if (paced !== null && target.startsWith(paced) && paced.length < target.length) shown = paced;
  else {
    const previous = shownRef.current;
    const extends_ = target.startsWith(previous);
    const end = wordEnd(target);
    if (extends_ && target.length - previous.length >= BURST_CHARS && performance.now() - lastArrival.current >= BURST_GAP_MS) {
      // A burst just landed: hold what is on screen; the effect paces the rest in.
      shown = previous;
    } else {
      // Never step back from what is already on screen.
      shown = extends_ && previous.length > end ? previous : target.slice(0, end);
    }
  }
  useEffect(() => { shownRef.current = shown; });
  useEffect(() => {
    const now = performance.now();
    const gap = now - lastArrival.current;
    lastArrival.current = now;
    if (!live || reduced) { if (paced !== null) setPaced(null); return undefined; }
    const backlog = target.length - shownRef.current.length;
    if (backlog <= 0 || !target.startsWith(shownRef.current)) return undefined;
    if (backlog < BURST_CHARS || gap < BURST_GAP_MS) {
      // Steady: only the half-written last word is held, briefly.
      if (paced !== null) setPaced(null);
      if (wordEnd(target) === target.length) return undefined;
      const timer = window.setTimeout(() => { shownRef.current = target; flush(n => n + 1); }, 140);
      return () => window.clearTimeout(timer);
    }
    let frame = 0;
    let last = now;
    let current = shownRef.current;
    // Hold what is on screen until the first paced frame.
    setPaced(current);
    const step = (time: number): void => {
      current = target.slice(0, nextWordReveal(current.length, target, time - last, time - now));
      last = time;
      if (current.length < target.length) {
        setPaced(current);
        frame = window.requestAnimationFrame(step);
      } else {
        shownRef.current = target;
        setPaced(null);
      }
    };
    frame = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, live]);
  return shown;
}

/**
 * Follow-scroll for a live chat. While following, growth glides the view
 * to the new end with the browser's own smooth scroll (it runs off the main
 * thread and retargets as the answer grows), not a jump per update. The
 * reader's own wheel, keys or scrollbar press release it at once, and
 * coming back to the end resumes it. `isProgrammatic()` tells the scroll
 * handler our movement from theirs.
 */
export function useFollowScroll(
  containerRef: { readonly current: HTMLElement | null },
  stickRef: { current: boolean },
  enabled: boolean,
  onRelease: () => void,
): { glide: () => void; isProgrammatic: () => boolean } {
  const frame = useRef(0);
  const until = useRef(0);
  const releaseRef = useRef(onRelease);
  releaseRef.current = onRelease;
  const api = useRef<{ glide: () => void; isProgrammatic: () => boolean } | null>(null);
  if (api.current === null) {
    api.current = {
      isProgrammatic: () => performance.now() < until.current,
      glide: () => {
        if (frame.current !== 0) return;
        // One request per frame, after layout has the new height.
        frame.current = window.requestAnimationFrame(() => {
          frame.current = 0;
          const element = containerRef.current;
          if (element === null || !stickRef.current) return;
          const end = element.scrollHeight - element.clientHeight;
          if (end - element.scrollTop <= 0.5) return;
          // Ours until the browser says the glide ended (scrollend), with a cap.
          until.current = performance.now() + 1500;
          // Far behind (a huge paste): no long glide through it.
          const far = end - element.scrollTop > element.clientHeight * 1.5;
          element.scrollTo({ top: end, behavior: reducedMotion() || far ? "auto" : "smooth" });
        });
      },
    };
  }
  useEffect(() => {
    const container = containerRef.current;
    if (!enabled || container === null) return undefined;
    const release = (): void => {
      if (!stickRef.current) return;
      stickRef.current = false;
      until.current = 0;
      window.cancelAnimationFrame(frame.current);
      frame.current = 0;
      // Stop a glide in flight where it is.
      container.scrollTo({ top: container.scrollTop, behavior: "auto" });
      releaseRef.current();
    };
    const onScrollEnd = (): void => {
      until.current = 0;
      // Growth that landed during the glide: carry on to the new end.
      if (stickRef.current && container.scrollHeight - container.clientHeight - container.scrollTop > 0.5) api.current!.glide();
    };
    // A chat that fits has nothing above to read: a wheel or key there releases nothing (it showed
    // the latest button over a chat with nowhere to go).
    const scrolls = (): boolean => container.scrollHeight - container.clientHeight > 1;
    const onWheel = (event: WheelEvent): void => { if (event.deltaY < 0 && scrolls()) release(); };
    const onKey = (event: KeyboardEvent): void => {
      if (["PageUp", "ArrowUp", "Home"].includes(event.key) && event.target === container && scrolls()) release();
    };
    // A press on the scroller itself (not its content) is the scrollbar.
    const onPointer = (event: PointerEvent): void => { if (event.target === container) release(); };
    const content = container.firstElementChild;
    const observer = typeof ResizeObserver === "function" && content !== null
      ? new ResizeObserver(() => api.current!.glide()) : null;
    if (observer !== null && content !== null) observer.observe(content);
    container.addEventListener("scrollend", onScrollEnd);
    container.addEventListener("wheel", onWheel, { passive: true });
    container.addEventListener("keydown", onKey);
    container.addEventListener("pointerdown", onPointer);
    return () => {
      observer?.disconnect();
      container.removeEventListener("scrollend", onScrollEnd);
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("keydown", onKey);
      container.removeEventListener("pointerdown", onPointer);
      window.cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [enabled, containerRef, stickRef]);
  return api.current;
}
