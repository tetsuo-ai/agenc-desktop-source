import { isWindowVisible, onWindowVisibility } from "./windowVisibility.js";

/**
 * Draws the chosen writing cursor over a text field: `highlight` holds the text as it shows, `layer` the cursor.
 * Presentation only. The field keeps editing, selection, IME and a11y.
 */
export function drawWritingCursor(textarea: HTMLTextAreaElement, highlight: HTMLElement, layer: HTMLElement):
  { readonly refresh: () => void; readonly stop: () => void } {
  const caret = layer.firstElementChild as HTMLElement;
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
    // Chromium measures nothing behind a line break that ends a piece of text; what follows it stands on the new line.
    if (offset > 0 && offset === text.textContent?.length && text.textContent.endsWith("\n")) {
      const next = walker.nextNode();
      if (next) { text = next; offset = 0; }
    }
    range.setStart(text, offset);
    range.collapse(true);
    layer.style.width = `${textarea.clientWidth}px`;
    layer.style.height = `${textarea.clientHeight}px`;
    const bounds = layer.getBoundingClientRect();
    let point = range.getBoundingClientRect();
    // It gives an empty line no height either: the line break that ends that line has it.
    if (!point.height && text.textContent?.[offset] === "\n") {
      range.setEnd(text, offset + 1);
      point = range.getClientRects()[0] ?? point;
    }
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
  schedule();
  return {
    refresh: schedule,
    stop: () => {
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
    },
  };
}
