export interface InterfaceColors {
  readonly sidebar: string;
  readonly chat: string;
  readonly raised: string;
  readonly menu: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly text: string;
  readonly muted: string;
  readonly accent: string;
  readonly link: string;
  readonly code: string;
}

export const INTERFACE_COLORS = [
  {
    id: "original", label: "Original", description: "Neutral grays",
    light: { sidebar: "#f7f7f8", chat: "#ffffff", raised: "#eeeef0", menu: "#f7f7f8", border: "#ddddE2", borderStrong: "#b4b4bc", text: "#252528", muted: "#62626c", accent: "#806200", link: "#1758ad", code: "#c22e47" },
    dark: { sidebar: "#1c1c1f", chat: "#141416", raised: "#242427", menu: "#1c1c1f", border: "#323237", borderStrong: "#62626c", text: "#ededf0", muted: "#a1a1aa", accent: "#e2c55b", link: "#81b5ff", code: "#e8697d" },
  },
  {
    id: "midnight", label: "Midnight", description: "Ink blue and periwinkle",
    light: { sidebar: "#f1f6fd", chat: "#f9feff", raised: "#e7ecf3", menu: "#f6fbff", border: "#d9dde1", borderStrong: "#a6a9ae", text: "#212325", muted: "#60656c", accent: "#3f58a4", link: "#0e68a3", code: "#aa423e" },
    dark: { sidebar: "#161c23", chat: "#0e131a", raised: "#21262e", menu: "#1b2128", border: "#2e3237", borderStrong: "#5b5f65", text: "#edf0f6", muted: "#9ea7b2", accent: "#a3c0ff", link: "#87caff", code: "#f79890" },
  },
  {
    id: "violet", label: "Violet", description: "Plum black and lavender",
    light: { sidebar: "#f7f4fc", chat: "#fefcff", raised: "#edeaf2", menu: "#fbf9ff", border: "#dddbe0", borderStrong: "#aaa8ad", text: "#232225", muted: "#65636b", accent: "#6848a0", link: "#525ca1", code: "#a3416d" },
    dark: { sidebar: "#1c1922", chat: "#141119", raised: "#27242d", menu: "#211f27", border: "#323037", borderStrong: "#605e65", text: "#f1eff5", muted: "#a8a4b1", accent: "#ccb1ff", link: "#b0beff", code: "#f096b9" },
  },
  {
    id: "moss", label: "Moss", description: "Green gray and mint",
    light: { sidebar: "#f1f8f4", chat: "#f9fffc", raised: "#e7eeea", menu: "#f5fcf9", border: "#d9dddb", borderStrong: "#a6aaa8", text: "#212322", muted: "#606663", accent: "#007149", link: "#00727e", code: "#9b5500" },
    dark: { sidebar: "#161d1a", chat: "#0e1411", raised: "#212824", menu: "#1b221f", border: "#2e3330", borderStrong: "#5b615e", text: "#edf1ef", muted: "#9ea9a4", accent: "#80d8ae", link: "#7cd3dd", code: "#e6a767" },
  },
  {
    id: "mocha", label: "Mocha", description: "Warm brown and amber",
    light: { sidebar: "#fbf4f0", chat: "#fffcf8", raised: "#f1eae6", menu: "#fff9f4", border: "#e0dbd8", borderStrong: "#aca8a5", text: "#252221", muted: "#6a635f", accent: "#8e4900", link: "#286b8d", code: "#a5473e" },
    dark: { sidebar: "#201a15", chat: "#17110d", raised: "#2b2420", menu: "#261f1b", border: "#35302d", borderStrong: "#635e5a", text: "#f4efec", muted: "#aea49d", accent: "#f8b172", link: "#93cbec", code: "#f29c90" },
  },
] as const satisfies readonly {
  id: string; label: string; description: string; light: InterfaceColors; dark: InterfaceColors;
}[];

export type InterfaceColorsId = typeof INTERFACE_COLORS[number]["id"];

interface CodeColors {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
  readonly headerBg: string;
  readonly comment: string;
  readonly keyword: string;
  readonly string: string;
  readonly number: string;
  readonly title: string;
  readonly type: string;
  readonly attr: string;
  readonly deletion: string;
}

/** Code surfaces and syntax are tuned together so every role clears 4.5:1. */
export const CODE_COLORS = {
  midnight: {
    dark: { bg: "#080c12", fg: "#e6e8f0", border: "#2e3237", headerBg: "#080c12", comment: "#9ba9bf", keyword: "#b9baff", string: "#91dfbc", number: "#f3ca85", title: "#8dc8f3", type: "#83d6cf", attr: "#f0a7a0", deletion: "#f1a2a2" },
    light: { bg: "#edf4f8", fg: "#253647", border: "#d9dde1", headerBg: "#edf4f8", comment: "#586878", keyword: "#4a49a8", string: "#1b6547", number: "#82500b", title: "#145785", type: "#0e686c", attr: "#963e3e", deletion: "#9d3030" },
  },
  violet: {
    dark: { bg: "#0d0a12", fg: "#e8e0ed", border: "#323037", headerBg: "#0d0a12", comment: "#aaa0b5", keyword: "#d0b5f4", string: "#b4dea6", number: "#ecc488", title: "#c3baff", type: "#a4d4d1", attr: "#e9a4bd", deletion: "#efa4b2" },
    light: { bg: "#f4f0f8", fg: "#31243b", border: "#dddbe0", headerBg: "#f4f0f8", comment: "#6a6173", keyword: "#68419c", string: "#366535", number: "#805016", title: "#5953a1", type: "#20676b", attr: "#963b68", deletion: "#a9324e" },
  },
  moss: {
    dark: { bg: "#080d0a", fg: "#e5eee7", border: "#2e3330", headerBg: "#080d0a", comment: "#9eafa4", keyword: "#aebedc", string: "#9adbb5", number: "#e5c48f", title: "#a3cfd0", type: "#8bd7c5", attr: "#e1b395", deletion: "#f0a7a3" },
    light: { bg: "#eff6f0", fg: "#26352b", border: "#d9dddb", headerBg: "#eff6f0", comment: "#5a6c60", keyword: "#4d568d", string: "#226444", number: "#795113", title: "#20636a", type: "#176b63", attr: "#884b29", deletion: "#a33737" },
  },
  mocha: {
    dark: { bg: "#0f0a07", fg: "#eee5dc", border: "#35302d", headerBg: "#0f0a07", comment: "#b3a49a", keyword: "#d8b6e4", string: "#b5d49e", number: "#f0c183", title: "#a9cce4", type: "#9bd2c5", attr: "#e9a794", deletion: "#efa7a7" },
    light: { bg: "#f8f0e9", fg: "#382d25", border: "#e0dbd8", headerBg: "#f8f0e9", comment: "#706258", keyword: "#734596", string: "#416336", number: "#87500c", title: "#285f82", type: "#246b61", attr: "#984335", deletion: "#a73030" },
  },
} as const satisfies Record<Exclude<InterfaceColorsId, "original">, { dark: CodeColors; light: CodeColors }>;

const LEGACY_COLORS: ReadonlyMap<string, InterfaceColorsId> = new Map([
  ["harbor", "midnight"], ["slate", "midnight"], ["plum", "violet"],
  ["grove", "moss"], ["ember", "mocha"],
]);

export function resolveInterfaceColors(value: unknown): InterfaceColorsId {
  if (typeof value !== "string") return "original";
  return INTERFACE_COLORS.find(preset => preset.id === value)?.id ?? LEGACY_COLORS.get(value) ?? "original";
}

/** Only built-in colors reach the DOM; Original restores the existing theme CSS. */
export function applyInterfaceColors(root: HTMLElement, value: unknown, dark: boolean, higherContrast = false): void {
  const id = resolveInterfaceColors(value);
  const colors = INTERFACE_COLORS.find(preset => preset.id === id)![dark ? "dark" : "light"];
  const code = id === "original" ? null : CODE_COLORS[id][dark ? "dark" : "light"];
  const tokens = {
    "--ui-surface-0": colors.chat,
    "--ui-surface-1": colors.sidebar,
    "--ui-surface-2": colors.raised,
    "--ui-text": colors.text,
    "--ui-text-muted": colors.muted,
    "--ui-border": colors.border,
    "--ui-border-strong": colors.borderStrong,
    "--ui-accent": colors.accent,
    "--ui-accent-soft": `color-mix(in srgb, ${colors.accent} 14%, ${colors.chat})`,
    "--menu-surface": colors.menu,
    "--link": colors.link,
    "--code-inline": colors.code,
    "--code-bg": code?.bg,
    "--code-fg": code?.fg,
    "--code-border": code?.border,
    "--code-header-bg": code?.headerBg,
    "--code-header-fg": code?.fg,
    "--code-header-border": code?.border,
    "--syn-comment": code?.comment,
    "--syn-keyword": code?.keyword,
    "--syn-string": code?.string,
    "--syn-number": code?.number,
    "--syn-title": code?.title,
    "--syn-type": code?.type,
    "--syn-attr": code?.attr,
    "--syn-deletion": code?.deletion,
  };
  root.dataset.interfaceColors = id;
  for (const [property, color] of Object.entries(tokens)) {
    if (id === "original") root.style.removeProperty(property);
    else root.style.setProperty(property, color!);
  }
  // Inline custom properties beat a stylesheet class, so the boost is written
  // here and removed again when higher contrast is off.
  applyContrastPaint(root, colors, id, dark, higherContrast);
}

/** Text at 7:1, borders and focus at 3:1. Strong and heavy borders stay a step apart. */
const TEXT_CONTRAST = 7;
const BORDER_CONTRAST = 3;
const STRONG_BORDER_CONTRAST = 4.5;
const HEAVY_BORDER_CONTRAST = 5.5;

/** Look surfaces used beside a preset, so faint look ink still clears on the timeline. */
const LOOK_SURFACES = {
  light: ["#ffffff", "#f9f9f9", "#f2f2f2"],
  dark: ["#171717", "#212121", "#2b2b2b", "#303030"],
} as const;

const HIGHER_CONTRAST_ONLY = [
  "--ui-focus",
  "--ui-input-focus",
  "--look-ink-2",
  "--look-ink-3",
  "--look-line",
  "--look-line-strong",
  "--look-line-heavy",
  "--look-field-line",
  "--glass-border",
  "--hairline",
] as const;

export interface ContrastPaint {
  readonly text: string;
  readonly muted: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly focus: string;
  readonly ink3: string;
  readonly heavy: string;
}

function parseHex(hex: string): [number, number, number] {
  const h = hex.slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function channelLuminance(value: number): number {
  const channel = value / 255;
  return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
}

function luminance(rgb: readonly number[]): number {
  return channelLuminance(rgb[0]!) * .2126 + channelLuminance(rgb[1]!) * .7152 + channelLuminance(rgb[2]!) * .0722;
}

function contrastRatio(foreground: readonly number[], background: readonly number[]): number {
  const a = luminance(foreground);
  const b = luminance(background);
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

function meets(foreground: readonly number[], backgrounds: readonly (readonly number[])[], minimum: number): boolean {
  return backgrounds.every(background => contrastRatio(foreground, background) >= minimum);
}

function formatHex(rgb: readonly number[]): string {
  return "#" + rgb.map(channel => channel.toString(16).padStart(2, "0")).join("");
}

/** Move `foreground` toward black or white until it clears `minimum` on every background. */
function boost(foreground: string, backgrounds: readonly string[], minimum: number): string {
  const fg = parseHex(foreground);
  const bgs = backgrounds.map(parseHex);
  if (meets(fg, bgs, minimum)) return foreground;
  const toward = (target: readonly number[]): string | null => {
    for (let step = 1; step <= 255; step++) {
      const mixed = fg.map((channel, index) => Math.round(channel + (target[index]! - channel) * (step / 255)));
      if (meets(mixed, bgs, minimum)) return formatHex(mixed);
    }
    return meets(target, bgs, minimum) ? formatHex(target) : null;
  };
  const average = bgs.reduce((sum, background) => sum + luminance(background), 0) / bgs.length;
  const first = luminance(fg) < average ? [0, 0, 0] : [255, 255, 255];
  const second = first[0] === 0 ? [255, 255, 255] : [0, 0, 0];
  return toward(first) ?? toward(second) ?? formatHex(first);
}

function contrastBackgrounds(colors: InterfaceColors, dark: boolean): string[] {
  return [colors.chat, colors.sidebar, colors.raised, colors.menu, ...LOOK_SURFACES[dark ? "dark" : "light"]];
}

/** Unchanged strings when higher contrast is off, so callers can compare tokens. */
export function contrastPaint(colors: InterfaceColors, higherContrast: boolean, dark: boolean): ContrastPaint {
  if (!higherContrast) {
    return {
      text: colors.text,
      muted: colors.muted,
      border: colors.border,
      borderStrong: colors.borderStrong,
      focus: colors.accent,
      ink3: "#8f8f8f",
      heavy: colors.borderStrong,
    };
  }
  const backgrounds = contrastBackgrounds(colors, dark);
  return {
    text: boost(colors.text, backgrounds, TEXT_CONTRAST),
    muted: boost(colors.muted, backgrounds, TEXT_CONTRAST),
    border: boost(colors.border, backgrounds, BORDER_CONTRAST),
    borderStrong: boost(colors.borderStrong, backgrounds, STRONG_BORDER_CONTRAST),
    focus: boost(colors.accent, backgrounds, BORDER_CONTRAST),
    ink3: boost("#8f8f8f", backgrounds, TEXT_CONTRAST),
    heavy: boost(colors.borderStrong, backgrounds, HEAVY_BORDER_CONTRAST),
  };
}

function applyContrastPaint(root: HTMLElement, colors: InterfaceColors, id: string, dark: boolean, enabled: boolean): void {
  if (!enabled) {
    for (const property of HIGHER_CONTRAST_ONLY) root.style.removeProperty(property);
    return;
  }
  const paint = contrastPaint(colors, true, dark);
  // Original text that already clears 7:1 stays on the stylesheet, so the
  // timeline's own ink is not replaced by a second near-black.
  if (id !== "original" || paint.text !== colors.text) root.style.setProperty("--ui-text", paint.text);
  root.style.setProperty("--ui-text-muted", paint.muted);
  root.style.setProperty("--ui-border", paint.border);
  root.style.setProperty("--ui-border-strong", paint.borderStrong);
  root.style.setProperty("--ui-focus", paint.focus);
  root.style.setProperty("--ui-input-focus", paint.muted);
  root.style.setProperty("--look-ink-2", paint.muted);
  root.style.setProperty("--look-ink-3", paint.ink3);
  root.style.setProperty("--look-line", paint.border);
  root.style.setProperty("--look-line-strong", paint.borderStrong);
  root.style.setProperty("--look-line-heavy", paint.heavy);
  root.style.setProperty("--look-field-line", paint.border);
  root.style.setProperty("--glass-border", paint.border);
  root.style.setProperty("--hairline", paint.border);
}
