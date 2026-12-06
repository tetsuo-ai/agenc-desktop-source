/**
 * Number keys answer the sheet on screen: 1 picks its first choice, 2 its
 * second. Nothing else does. A key belongs to whatever has focus: a digit
 * counts only when focus is in the sheet or on no control at all, so a
 * digit typed into the composer or an answer box stays text, and one
 * pressed while another control has focus goes to that control. Enter or
 * Space belongs to the focused control, so neither is ever an implicit
 * answer.
 */
export function sheetShortcutDigit(event: KeyboardEvent, sheet: Element | null): number | null {
  const target = event.target instanceof Element ? event.target : null;
  const page = target?.ownerDocument;
  const elsewhere = target !== null && target !== page?.body && target !== page?.documentElement &&
    !(sheet?.contains(target) ?? false);
  if (
    sheet === null || elsewhere ||
    event.defaultPrevented || event.repeat || event.isComposing ||
    event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
    target?.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
  ) {
    return null;
  }
  return /^[1-9]$/.test(event.key) ? Number(event.key) : null;
}
