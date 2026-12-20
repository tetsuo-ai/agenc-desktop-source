import type { CSSProperties } from "react";

export interface AnsiSpan { readonly text: string; readonly style: CSSProperties }
const PALETTE = ["#8b949e", "#ff7b72", "#7ee787", "#e3b341", "#79c0ff", "#d2a8ff", "#76e3ea", "#e6edf3", "#a1a1aa", "#ffa198", "#a5f3b4", "#f8d477", "#a5d6ff", "#e2c5ff", "#b3f0ff", "#ffffff"];
function indexedColor(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
  if (n < 16) return PALETTE[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v}, ${v}, ${v})`; }
  const cube = [0, 95, 135, 175, 215, 255];
  const c = n - 16;
  return `rgb(${cube[Math.floor(c / 36)]}, ${cube[Math.floor(c / 6) % 6]}, ${cube[c % 6]})`;
}
/** SGR only. OSC links, terminal commands and other control bytes never become
 * markup or actions. This is a text viewer, not an interactive PTY. */
export function ansiSpans(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let style: CSSProperties = {};
  // Strip complete or unfinished OSC strings, including OSC 8 hyperlinks.
  const safe = text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\|$)/g, "");
  const escapes = /\x1b\[([0-?]*)([ -/]*)([@-~])|\x1b\[[0-?]*$|\x1b[^[]?/g;
  let cursor = 0;
  const append = (value: string) => {
    const clean = value.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, "");
    if (clean) spans.push({ text: clean, style: { ...style } });
  };
  for (const match of safe.matchAll(escapes)) {
    append(safe.slice(cursor, match.index));
    cursor = match.index! + match[0].length;
    if (match[3] !== "m" || match[2] !== "" || !/^[\d;]*$/.test(match[1])) continue;
    const codes = match[1].split(";").map(value => Number(value || 0));
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 0) style = {};
      else if (code === 1) style.fontWeight = 700;
      else if (code === 3) style.fontStyle = "italic";
      else if (code === 4) style.textDecoration = "underline";
      else if (code === 22) delete style.fontWeight;
      else if (code === 23) delete style.fontStyle;
      else if (code === 24) delete style.textDecoration;
      else if (code === 39) delete style.color;
      else if (code === 49) delete style.backgroundColor;
      else if (code >= 30 && code <= 37) style.color = PALETTE[code - 30];
      else if (code >= 90 && code <= 97) style.color = PALETTE[code - 90 + 8];
      else if (code >= 40 && code <= 47) style.backgroundColor = PALETTE[code - 40];
      else if (code >= 100 && code <= 107) style.backgroundColor = PALETTE[code - 100 + 8];
      else if (code === 38 || code === 48) {
        let color: string | undefined;
        if (codes[i + 1] === 5) { color = indexedColor(codes[i + 2]); i += 2; }
        else if (codes[i + 1] === 2) {
          const rgb = codes.slice(i + 2, i + 5);
          if (rgb.length === 3 && rgb.every(v => v >= 0 && v <= 255)) color = `rgb(${rgb.join(", ")})`;
          i += 4;
        }
        if (color) style[code === 38 ? "color" : "backgroundColor"] = color;
      }
    }
  }
  append(safe.slice(cursor));
  return spans;
}

/** Visible characters only, matching the output box: no SGR and no other controls. */
export function ansiPlainText(text: string): string {
  return ansiSpans(text).map(span => span.text).join("");
}
