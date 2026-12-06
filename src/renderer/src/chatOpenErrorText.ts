/**
 * Opening a chat reads its history and effort from Core, and may resume the
 * chat first. When that fails, the error is Core's or the bridge's own
 * wording, often wrapped by Electron ("Error invoking remote method ...") and
 * naming internal calls or session ids. The chat shows what it means for the
 * user instead; the details stay in the app log, where the main process
 * already records every failed IPC call.
 */
export function describeChatOpenFailure(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/daemon is not connected|daemon is shutting down|superseded by a daemon reconnect|Reconnecting to the daemon/i.test(text)) {
    return "This chat is waiting for AgenC's local service, which is reconnecting. Sending resumes when it is back.";
  }
  return "Couldn't open this chat.";
}
