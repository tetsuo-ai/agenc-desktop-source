/** app.exit can skip unload. Wait for the shell to commit pending edits, even
 * when shutdown is fast, but never let a stalled renderer prevent a quit. */
export async function saveBeforeExit(contents: {
  executeJavaScript(source: string): Promise<unknown>;
  session: { flushStorageData(): void };
} | undefined): Promise<void> {
  if (!contents) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      contents.executeJavaScript('window.dispatchEvent(new Event("agenc:save-drafts"))'),
      new Promise(resolve => { timer = setTimeout(resolve, 1000); }),
    ]);
  } catch { /* The window may already be closing. */ }
  finally { clearTimeout(timer); }
  try { contents.session.flushStorageData(); } catch { /* Already destroyed. */ }
}

const TYPED = new Set(["keyDown", "rawKeyDown", "char", "mouseUp"]);

/** The engine writes local storage up to a minute late, and a crash or a power cut comes without a word.
 * So what somebody typed, or cleared by sending, is on the disk a second or two later. At most one write a second. */
export function saveWhileTyping(contents: {
  on(event: "input-event", listener: (event: unknown, input: { type: string }) => void): unknown;
  isDestroyed(): boolean;
  session: { flushStorageData(): void };
}): void {
  let waiting = false, again = false;
  const later = (): void => {
    waiting = true;
    setTimeout(() => {
      waiting = false;
      if (contents.isDestroyed()) return;
      contents.session.flushStorageData();
      // The page itself writes up to half a second after the last letter. One more turn covers it.
      if (again) { again = false; later(); }
    }, 1000).unref();
  };
  contents.on("input-event", (_event, { type }) => {
    if (!TYPED.has(type)) return;
    if (waiting) again = true;
    else later();
  });
}
