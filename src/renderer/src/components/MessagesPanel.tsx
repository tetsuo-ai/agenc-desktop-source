import { useLayoutEffect, useRef, useState } from "react";
import { getWhisperConfig } from "../whisperMode.js";

// Counts the visits. A pane that is wanted again before it has left stays.
let visit = 0;

// Share geometry and preset IDs only. Conversations live in a separate renderer.
export function MessagesPanel({ settings }: { readonly settings?: { current: boolean } }) {
  const panel = useRef<HTMLElement>(null);
  const [attempt, retry] = useState(0);
  useLayoutEffect(() => {
    const target = panel.current;
    const show = window.agenc.openMessages;
    if (!target || !show) return;
    const current = ++visit;
    let initial = true;
    let disposed = false;
    let last = "";
    // Returning from Settings remounts .app. Its entrance transform can
    // push the pane past the window and does not trigger a ResizeObserver.
    const entrance = target.closest(".app")?.getAnimations?.().find(animation =>
      animation instanceof CSSAnimation && animation.animationName === "view-in" &&
      animation.playState === "running");
    let entering = !!entrance;
    const measure = () => {
      if (disposed || entering) return;
      const {x, y, width, height} = target.getBoundingClientRect();
      if (!width || !height) return;
      // The private view is a single rectangle. Share the window's one
      // title strip, reserving room for navigation when the rail closes.
      const strip = target.previousElementSibling;
      const title = strip?.classList.contains("topbar") ? strip.getBoundingClientRect() : null;
      const shared = !!title && title.top >= 0 && Math.abs(title.bottom - y) < 1 &&
        Math.abs(title.left - x) < 1 && Math.abs(title.width - width) < 1;
      const top = shared ? title.top : y;
      const reveal = shared ? strip?.querySelector(".sidebar-reveal") : null;
      const badge = reveal?.querySelector(".sidebar-reveal-badge");
      const box = {
        x, y: top, width, height: height + y - top,
        navigation: !reveal ? "none" : !badge ? "show" : badge.classList.contains("is-error") ? "error" : "accent",
        fullscreen: document.documentElement.classList.contains("window-fullscreen"),
      };
      const root = document.documentElement;
      // A native child view paints above the shell, including its startup
      // curtain. Wait for the shell to become usable before opening the inbox.
      if (root.classList.contains("startup-loading-active")) {
        if (last) void show(null, false).catch(() => {});
        initial = true;
        last = "";
        return;
      }
      const theme = [
        root.classList.contains("theme-dark") ? "dark" : "light",
        root.dataset.interfaceColors ?? "original",
        root.classList.contains("tl-look") ? "look" : "classic",
        root.classList.contains("theme-glass") ? "glass" : "flat",
        root.dataset.caretStyle ?? "underline",
        getWhisperConfig().waveStyle,
        getWhisperConfig().intensity,
      ].join(":");
      const next = JSON.stringify([box, theme, window.devicePixelRatio]);
      if (last === next) return;
      last = next;
      const account = initial && !!settings?.current;
      void show(box, initial, theme, account).then(opened => {
        if (opened && !disposed && account && settings) settings.current = false;
      }).catch(() => {});
      initial = false;
    };
    if (entrance) {
      const ready = () => { entering = false; measure(); };
      void entrance.finished.then(ready, ready);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    const strip = target.previousElementSibling;
    if (strip?.classList.contains("topbar")) observer.observe(strip);
    const palette = new MutationObserver(measure);
    palette.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-interface-colors", "data-caret-style"] });
    if (strip?.classList.contains("topbar")) palette.observe(strip, {childList:true, subtree:true, attributes:true, attributeFilter:["class"]});
    window.addEventListener("resize", measure);
    measure();
    return () => {
      disposed = true;
      observer.disconnect();
      palette.disconnect();
      window.removeEventListener("resize", measure);
      // The pane lies above the shell. It leaves once the next page is drawn, else the empty place under it shows for a frame.
      const leave = () => { if (visit === current) void show(null, false).catch(() => {}); };
      if (document.hidden) leave();
      else requestAnimationFrame(() => requestAnimationFrame(leave));
    };
  }, [attempt, settings]);
  return <section ref={panel} className="panel market-workspace-panel" aria-label="Messages">
    <button className="messages-reopen" type="button" onClick={() => retry(n => n + 1)}>Open private messages</button>
  </section>;
}
