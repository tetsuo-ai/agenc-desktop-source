import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { useLayoutEffect, useRef, type RefObject } from "react";

/** Presentation only. The textarea retains editing, selection, IME and a11y. */
export function ComposerCaret({ textareaRef, highlightRef, value, disabled }: {
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
  readonly highlightRef: RefObject<HTMLDivElement | null>;
  readonly value: string;
  readonly disabled: boolean;
}) {
  const layerRef = useRef<HTMLDivElement>(null);
  const refreshRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    const textarea = textareaRef.current;
    const highlight = highlightRef.current;
    const layer = layerRef.current;
    const caret = layer?.firstElementChild as HTMLElement | null;
    if (!textarea || !highlight || !layer || !caret) return;
    const range = document.createRange();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const forced = window.matchMedia("(forced-colors: active)");
    let frame = 0;
    let composing = false;
    let visible = false;
    let wasIdle = false;
    let lastX = 0;
    let lastY = 0;
    let pulse: Animation | undefined;

    const hide = () => {
      layer.dataset.visible = "false";
      layer.dataset.idle = "false";
      delete textarea.dataset.customCaret;
      visible = false;
      pulse?.cancel();
    };
    const update = () => {
      frame = 0;
      const focused = document.activeElement === textarea && document.hasFocus();
      // An empty composer keeps its insertion hint without taking keyboard
      // focus from a project picker, another field, or the rest of the app.
      const idle = !focused && textarea.value.length === 0;
      // Bidi caret affinity and IME candidate placement remain browser-owned.
      if ((!focused && !idle) || !isWindowVisible() ||
          textarea.disabled || textarea.readOnly || composing || forced.matches ||
          textarea.selectionStart !== textarea.selectionEnd ||
          /[\u0590-\u08ff\u200e-\u200f\u202a-\u202e\u2066-\u2069]/u.test(textarea.value)) {
        hide();
        return;
      }
      const style = getComputedStyle(textarea);
      if (style.direction !== "ltr") { hide(); return; }
      // Measure the actual visible text, including mention spans and scrolling.
      // A separately styled mirror can drift in glyph shaping and soft wraps.
      const walker = document.createTreeWalker(highlight, NodeFilter.SHOW_TEXT);
      let text = walker.nextNode();
      let offset = textarea.selectionStart;
      while (text && offset > (text.textContent?.length ?? 0)) {
        offset -= text.textContent?.length ?? 0;
        text = walker.nextNode();
      }
      if (!text) { hide(); return; }
      range.setStart(text, offset);
      range.collapse(true);
      layer.style.width = `${textarea.clientWidth}px`;
      layer.style.height = `${textarea.clientHeight}px`;
      const bounds = layer.getBoundingClientRect();
      const point = range.getBoundingClientRect();
      const scale = bounds.width / textarea.clientWidth;
      if (!scale || !point.height) { hide(); return; }
      const x = (point.left - bounds.left) / scale;
      const y = (point.top - bounds.top) / scale + (point.height / scale - 18) / 2;
      if (x < 0 || x > textarea.clientWidth || y + 18 < 0 || y > textarea.clientHeight) {
        hide();
        return;
      }
      const snap = !visible || idle !== wasIdle || reduced.matches || Math.abs(y - lastY) > 2;
      caret.style.transition = snap ? "none" : "";
      caret.style.transform = `translate(${x}px, ${y}px)`;
      layer.dataset.visible = "true";
      layer.dataset.idle = String(idle);
      if (focused) textarea.dataset.customCaret = "true";
      else delete textarea.dataset.customCaret;
      const shape = caret.firstElementChild as HTMLElement;
      if (!snap && document.documentElement.dataset.caretStyle === "liquid") {
        shape.getAnimations().forEach((animation) => animation.cancel());
        shape.animate([
          { scale: `${1 + Math.min(Math.abs(x - lastX) / 38, .42)} ${1 - Math.min(Math.abs(x - lastX) / 120, .12)}` },
          { scale: "1 1" },
        ], { duration: 160, easing: "ease-out" });
      }
      if (idle) {
        pulse?.cancel();
        shape.getAnimations().forEach((animation) => animation.cancel());
      } else if (!visible || wasIdle || x !== lastX || y !== lastY) {
        pulse?.cancel();
        pulse = reduced.matches ? undefined : caret.animate(
          [{ opacity: 1 }, { opacity: .28 }, { opacity: 1 }],
          { duration: 1100, delay: 650, iterations: Infinity, easing: "ease-in-out" },
        );
      }
      if (reduced.matches) { pulse?.cancel(); shape.getAnimations().forEach((a) => a.cancel()); }
      lastX = x;
      lastY = y;
      visible = true;
      wasIdle = idle;
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const compositionStart = () => { composing = true; hide(); };
    const compositionEnd = () => { composing = false; schedule(); };
    const scroll = () => { visible = false; schedule(); };
    const blur = () => { hide(); schedule(); };
    const visibility = () => { if (!isWindowVisible()) hide(); else schedule(); };
    const events = ["input", "focus", "keyup", "click", "select"] as const;
    events.forEach((event) => textarea.addEventListener(event, schedule));
    textarea.addEventListener("blur", blur);
    textarea.addEventListener("scroll", scroll);
    textarea.addEventListener("compositionstart", compositionStart);
    textarea.addEventListener("compositionend", compositionEnd);
    document.addEventListener("selectionchange", schedule);
    const unsubscribeVisibility = onWindowVisibility(visibility);
    window.addEventListener("blur", blur);
    window.addEventListener("focus", schedule);
    reduced.addEventListener("change", schedule);
    forced.addEventListener("change", schedule);
    const resize = new ResizeObserver(schedule);
    resize.observe(textarea);
    const theme = new MutationObserver(schedule);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-caret-style"] });
    document.fonts.addEventListener("loadingdone", schedule);
    refreshRef.current = schedule;
    schedule();
    return () => {
      refreshRef.current = null;
      cancelAnimationFrame(frame);
      hide();
      caret.getAnimations().forEach((a) => a.cancel());
      (caret.firstElementChild as HTMLElement).getAnimations().forEach((a) => a.cancel());
      resize.disconnect();
      theme.disconnect();
      events.forEach((event) => textarea.removeEventListener(event, schedule));
      textarea.removeEventListener("blur", blur);
      textarea.removeEventListener("scroll", scroll);
      textarea.removeEventListener("compositionstart", compositionStart);
      textarea.removeEventListener("compositionend", compositionEnd);
      document.removeEventListener("selectionchange", schedule);
      unsubscribeVisibility();
      window.removeEventListener("blur", blur);
      window.removeEventListener("focus", schedule);
      reduced.removeEventListener("change", schedule);
      forced.removeEventListener("change", schedule);
      document.fonts.removeEventListener("loadingdone", schedule);
    };
  }, [textareaRef, highlightRef]);

  useLayoutEffect(() => { refreshRef.current?.(); }, [value, disabled]);

  return <div ref={layerRef} className="composer-caret-layer" aria-hidden="true">
    <span className="composer-caret"><span className="composer-caret-shape" /></span>
  </div>;
}
