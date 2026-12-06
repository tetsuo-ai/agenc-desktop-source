/**
 * The chat look (timeline switch): sending a message turns the page. The view
 * moves so the new message (its time line, when it has one) sits
 * --look-send-top below the top of the transcript, and the newest turn is
 * held at least as tall as the rest of the
 * view (a min-height on the transcript's content), so the answer fills the
 * space under the message without the view moving. The view then stays where
 * it is until the person scrolls; reaching the end by hand or with the latest
 * button follows the answer again, as before. A chat opened or switched to
 * starts at its end with no extra height.
 */
import { useEffect, useMemo, useRef, type RefObject } from "react";

import { MOTION, reducedMotion } from "../../motion.js";

/** The fallback for --look-send-top. */
export const SEND_TOP = 24;

/** A CSS cubic-bezier() timing function (the motion clock's curves) as a function of time. */
export function bezierCurve(css: string): (t: number) => number {
  const [x1 = 0, y1 = 0, x2 = 1, y2 = 1] = (css.match(/-?\d*\.?\d+/g) ?? []).map(Number);
  const at = (a: number, b: number, s: number): number => 3 * (1 - s) * (1 - s) * s * a + 3 * (1 - s) * s * s * b + s * s * s;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    let low = 0;
    let high = 1;
    let s = t;
    for (let i = 0; i < 24; i += 1) {
      const x = at(x1, x2, s);
      if (Math.abs(x - t) < 1e-5) break;
      if (x < t) low = s; else high = s;
      s = (low + high) / 2;
    }
    return at(y1, y2, s);
  };
}

const easeOut = bezierCurve(MOTION.easeOut);

/**
 * Where the view goes and how tall the content must be so it can: the
 * message's top `gap` below the top of the view, and content tall enough that
 * the scroller can reach that position. All in the scroller's CSS pixels;
 * `messageTop` and `contentTop` measured from the top of its scrolled content.
 */
export function sendAnchorLayout(input: {
  readonly messageTop: number;
  readonly contentTop: number;
  readonly clientHeight: number;
  readonly paddingBottom: number;
  readonly gap: number;
}): { readonly scrollTop: number; readonly minHeight: number } {
  const scrollTop = Math.max(0, input.messageTop - input.gap);
  // scrollHeight = contentTop + content + paddingBottom must reach scrollTop + clientHeight.
  const minHeight = Math.max(0, scrollTop + input.clientHeight - input.contentTop - input.paddingBottom);
  return { scrollTop, minHeight };
}

export interface SendAnchor {
  /** A message was sent: hold it near the top once there are `messages` of the person's messages on screen. */
  send(messages: number): void;
  /** The view is the person's again (they scrolled, jumped to the latest or picked a prompt). */
  release(): void;
  /** A chat opened: nothing held, no extra height. */
  reset(): void;
  /** The view is held at the newest message, or on its way there. */
  holding(): boolean;
  /** The person scrolled the transcript themselves a moment ago (wheel, touch, keys, scrollbar). */
  byPerson(): boolean;
}

interface AnchorState {
  /** The newest turn keeps its min-height (after a send in this view). */
  active: boolean;
  /** The view is held at the newest message. */
  held: boolean;
  /** Waiting for the sent message to be drawn: how many messages there must be. */
  waitFor: number;
  waitUntil: number;
  /** Where the view is held, in the scroller's pixels. */
  target: number;
  minHeight: number;
  /** The last time the person touched the scroller with something that scrolls. */
  input: number;
}

const PERSON_WINDOW = 800;
const WAIT_LIMIT = 5000;

/**
 * `onHeldLayout` hears the distance from the held view to the end of the
 * content each time the content changes, so the latest button can show once
 * the answer runs past the bottom.
 */
export function useSendAnchor(
  scroller: RefObject<HTMLElement | null>,
  enabled: boolean,
  onHeldLayout: (distance: number) => void,
): SendAnchor {
  const state = useRef<AnchorState>({ active: false, held: false, waitFor: 0, waitUntil: 0, target: 0, minHeight: 0, input: Number.NEGATIVE_INFINITY });
  const heard = useRef(onHeldLayout);
  heard.current = onHeldLayout;

  const api = useMemo(() => {
    let frame = 0;
    const stop = (): void => {
      if (frame !== 0) cancelAnimationFrame(frame);
      frame = 0;
    };
    /** The page turn: the motion clock's medium time on its ease-out curve; reduced motion jumps. */
    const glide = (root: HTMLElement): void => {
      stop();
      const from = root.scrollTop;
      if (reducedMotion() || Math.abs(state.current.target - from) < 1) {
        root.scrollTop = state.current.target;
        return;
      }
      const start = performance.now();
      const step = (now: number): void => {
        // The person scrolled meanwhile: the view is theirs.
        if (state.current.input > start || !state.current.held) { frame = 0; return; }
        const t = Math.min(1, (now - start) / MOTION.medium);
        root.scrollTop = from + (state.current.target - from) * easeOut(t);
        frame = t < 1 ? requestAnimationFrame(step) : 0;
      };
      frame = requestAnimationFrame(step);
    };
    const parts = (): { root: HTMLElement; content: HTMLElement } | null => {
      const root = scroller.current;
      const content = root?.querySelector<HTMLElement>(":scope > .transcript-inner") ?? null;
      return root && content ? { root, content } : null;
    };
    const messages = (content: HTMLElement): NodeListOf<HTMLElement> =>
      content.querySelectorAll<HTMLElement>(":scope > .msg-user-wrap");
    const setMinHeight = (content: HTMLElement, value: number): void => {
      const s = state.current;
      if (Math.abs(s.minHeight - value) < 0.5) return;
      s.minHeight = value;
      content.style.minHeight = value > 0 ? `${value}px` : "";
    };
    /** Measures the newest message and holds the view there; `move` glides to it. */
    const place = (move: boolean): void => {
      const s = state.current;
      const found = parts();
      if (!s.active || found === null) return;
      const { root, content } = found;
      const list = messages(content);
      if (s.waitFor > 0) {
        if (list.length < s.waitFor) {
          if (performance.now() > s.waitUntil) { s.waitFor = 0; s.held = false; }
          return;
        }
        s.waitFor = 0;
        move = true;
      }
      const newest = list[list.length - 1];
      if (newest === undefined) return;
      // The time over a message belongs to it: the page turns to the time.
      const time = newest.previousElementSibling;
      const message = time?.classList.contains("tl-turn-time") ? time : newest;
      const box = root.getBoundingClientRect();
      // Scroll offsets are the scroller's own pixels; rectangles are the page's (a zoomed preview differs).
      const scale = box.height > 0 ? root.clientHeight / box.height : 1;
      const style = getComputedStyle(root);
      const gap = Number.parseFloat(style.getPropertyValue("--look-send-top"));
      const layout = sendAnchorLayout({
        messageTop: root.scrollTop + (message.getBoundingClientRect().top - box.top) * scale,
        contentTop: root.scrollTop + (content.getBoundingClientRect().top - box.top) * scale,
        clientHeight: root.clientHeight,
        paddingBottom: Number.parseFloat(style.paddingBottom) || 0,
        gap: Number.isFinite(gap) ? gap : SEND_TOP,
      });
      setMinHeight(content, layout.minHeight);
      if (!s.held) return;
      const moved = Math.abs(layout.scrollTop - s.target) > 0.5;
      s.target = layout.scrollTop;
      if (move) {
        glide(root);
      } else if (moved && frame === 0 && Math.abs(root.scrollTop - s.target) > 0.5) {
        // Something above the message changed size: keep the message where it was put.
        root.scrollTop = s.target;
      }
      heard.current(root.scrollHeight - s.target - root.clientHeight);
    };
    const anchor: SendAnchor & { place: (move: boolean) => void; stop: () => void } = {
      place,
      stop,
      send(count) {
        const s = state.current;
        s.active = true;
        s.held = true;
        s.waitFor = Math.max(1, count);
        s.waitUntil = performance.now() + WAIT_LIMIT;
        place(true);
      },
      release() {
        stop();
        state.current.held = false;
        state.current.waitFor = 0;
      },
      reset() {
        stop();
        const s = state.current;
        s.active = false;
        s.held = false;
        s.waitFor = 0;
        const found = parts();
        if (found !== null) setMinHeight(found.content, 0);
      },
      holding: () => state.current.held,
      byPerson: () => performance.now() - state.current.input < PERSON_WINDOW,
    };
    return anchor;
  }, [scroller]);

  useEffect(() => {
    const root = scroller.current;
    if (!enabled || root === null) return undefined;
    const content = root.querySelector<HTMLElement>(":scope > .transcript-inner");
    const touched = (): void => { state.current.input = performance.now(); };
    // The scrollbar is the scroller itself; a press inside the content is not a scroll.
    const pressed = (event: PointerEvent): void => { if (event.target === root) touched(); };
    root.addEventListener("wheel", touched, { passive: true });
    root.addEventListener("touchmove", touched, { passive: true });
    root.addEventListener("keydown", touched);
    root.addEventListener("pointerdown", pressed);
    // Content that grows, a view that resizes: measure again. The height an
    // answer takes from the held space keeps the content's total, so nothing moves.
    const observer = new ResizeObserver(() => api.place(false));
    observer.observe(root);
    if (content !== null) observer.observe(content);
    return () => {
      root.removeEventListener("wheel", touched);
      root.removeEventListener("touchmove", touched);
      root.removeEventListener("keydown", touched);
      root.removeEventListener("pointerdown", pressed);
      observer.disconnect();
      api.stop();
    };
  }, [scroller, enabled, api]);

  return api;
}
