import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/** Measure rendered lines so wrapping and font-size changes count as lines too. */
export function SentText({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => {
      const style = getComputedStyle(node);
      const line = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5;
      setHeight(line * 12);
      setLong(node.scrollHeight > line * 12 + 1);
    };
    const expand = () => setOpen(true);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener("chat-find-expand", expand);
    measure();
    return () => { observer.disconnect(); node.removeEventListener("chat-find-expand", expand); };
  }, [children]);
  const collapsed = long && !open;
  return <>
    <div id={long ? id : undefined} ref={ref} className="msg-user-text" style={collapsed
      ? { maxHeight: height, overflow: "hidden", maskImage: "linear-gradient(black 90%, transparent)" } : undefined}>{children}</div>
    {long && <button type="button" aria-controls={id} aria-expanded={open}
      onClick={() => setOpen(value => !value)}>{open ? "Show less" : "Show more"}</button>}
  </>;
}
