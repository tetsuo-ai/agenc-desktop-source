/**
 * With the chat look, the links and files the chat shows open inside Desktop, never in another app
 * (product decision, 2026-11-18): a web page in Desktop's own browser pane, a file in a new tab of that pane.
 */

/**
 * Only an https address opens as a web page. A link in the chat is text an agent wrote, and the
 * app's other opener hands anything that is not a web address to the system as a file or another
 * app (see openWebAddress in components/market/parts.tsx). An http address is refused too: it can
 * reach a service on this computer as easily as a page.
 */
export function isWebPage(address: string): boolean {
  return /^https:\/\/[^\s]+$/i.test(address);
}

/** Opens an https page in a new tab of Desktop's browser pane. False, and nothing opens, for any other address. */
export function openWebPageInDesktop(address: string): boolean {
  if (!isWebPage(address)) return false;
  void window.agenc.browserShow(true).catch(() => {});
  void window.agenc.browserNewTab(address).catch(() => {});
  return true;
}

/**
 * Opens a file the chat shows in a new tab of the pane. The main process checks it first: inside the
 * chat's folder when `cwd` is given (a file an answer named), else an existing file the person attached.
 */
export function openFileInDesktop(path: string, cwd?: string): void {
  void window.agenc.browserOpenChatFile(path, cwd).catch(() => {});
}
