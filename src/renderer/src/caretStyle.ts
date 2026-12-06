/** Stable preference IDs, in the order of the approved motion study. */
export const CARET_STYLES = [
  { value: "pill", label: "Soft pill" },
  { value: "liquid", label: "Fluid beam" },
  { value: "underline", label: "Gliding underline" },
  { value: "block", label: "Glass block" },
  { value: "ibeam", label: "Soft I-beam" },
] as const;

export type CaretStyle = typeof CARET_STYLES[number]["value"];

export function resolveCaretStyle(value: unknown): CaretStyle {
  return CARET_STYLES.find((style) => style.value === value)?.value ?? "underline";
}
