/** A terminal request rejected before any input was sent to its PTY. */
export class TerminalPreDispatchError extends Error {}

/** A window request rejected before any native window call was made. */
export class DesktopWindowPreDispatchError extends Error {}
