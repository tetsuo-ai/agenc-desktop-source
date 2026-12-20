/** Capture plain F6 before a terminal can send it to the shell. Ctrl+F6 belongs to TerminalPane. */
export function cycleChatArea(event: KeyboardEvent): void {
  if (event.key !== "F6" || event.ctrlKey || event.metaKey || event.altKey ||
      event.defaultPrevented || event.isComposing) return;

  const active = document.activeElement;
  if (active?.closest('[role="menu"], [role="dialog"], [role="alertdialog"]') ||
      document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;

  // Use the primary panel only, even when other chats are displayed alongside it.
  const sidebar = document.querySelector<HTMLElement>(".app-sidebar:not([inert])");
  const chat = document.querySelector<HTMLElement>(".work-row > .panel .transcript-zone");
  const composer = document.querySelector<HTMLElement>(".work-row > .panel .composer");
  const areas: { root: HTMLElement; target: HTMLElement }[] = [];
  function add(root: HTMLElement | null, target: HTMLElement | null | undefined): void {
    if (root && target && !target.closest('[hidden], [inert], [aria-hidden="true"]') &&
        target.checkVisibility({ visibilityProperty: true })) areas.push({ root, target });
  }

  add(sidebar, sidebar?.querySelector<HTMLElement>('.session-item-main[aria-current="page"]') ?? sidebar);
  // A folded project can keep its active row mounted but inaccessible.
  if (!areas.length) add(sidebar, sidebar);
  add(chat, chat?.querySelector(".transcript"));
  add(composer, composer?.querySelector(".composer-input-stack textarea:enabled"));
  // The closing side stack remains mounted through its width transition.
  for (const panel of document.querySelectorAll<HTMLElement>("[data-focus-panel]")) add(panel, panel);
  if (!areas.length) return;

  const current = areas.findIndex(({ root }) => root.contains(active));
  const next = current < 0 ? (event.shiftKey ? areas.length - 1 : 0)
    : (current + (event.shiftKey ? -1 : 1) + areas.length) % areas.length;
  event.preventDefault();
  event.stopPropagation();
  areas[next].target.focus();
}
