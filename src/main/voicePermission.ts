import type { WebContents } from "electron";

/** Only the main shell can show notices. Recording still needs a fresh activation. */
export function installVoicePermission(shell: WebContents, document: string): void {
  const gate = voicePermissionGate(shell, document, () => true, { notifications: true });
  shell.ipc.handle("agenc:armVoiceCapture", (event) => {
    if (event.senderFrame === shell.mainFrame) gate.arm();
  });
}

/** Scope a one-use audio permission to one document and its own session. */
export function voicePermissionGate(shell: WebContents, document: string, enabled: () => boolean,
  { notifications = false }: { notifications?: boolean } = {}) {
  let until = 0;
  const expected = new URL(document);
  const sameDocument = (address?: string) => {
    try {
      const url = new URL(address ?? "");
      url.hash = "";
      return url.href === expected.href;
    } catch { return false; }
  };
  expected.hash = "";
  const sameOrigin = (origin: string | undefined) => expected.protocol === "file:"
    ? origin === "file://" || origin === "file:///"
    : origin === expected.origin || origin === expected.origin + "/";
  const trusted = (requester: WebContents | null, details: { isMainFrame: boolean; requestingUrl?: string; securityOrigin?: string }) =>
    requester === shell && !shell.isDestroyed() && details.isMainFrame &&
    sameDocument(shell.mainFrame.url) && sameDocument(details.requestingUrl) &&
    (details.securityOrigin === undefined || sameOrigin(details.securityOrigin));
  const armed = () => Date.now() < until && enabled();
  const clear = () => { until = 0; };
  shell.on("did-start-navigation", (_event, _url, inPlace, main) => {
    if (main && !inPlace) until = 0;
  });
  shell.session.setPermissionRequestHandler((requester, permission, callback, details) => {
    if (!trusted(requester, details)) return callback(false);
    if (permission === "notifications") return callback(notifications);
    const allow = permission === "media" && armed() && "mediaTypes" in details &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
    if (allow) clear();
    callback(allow);
  });
  shell.session.setPermissionCheckHandler((requester, permission, origin, details) =>
    trusted(requester, details) && (sameOrigin(origin) || sameDocument(origin)) &&
    (permission === "notifications" ? notifications : permission === "media" && details.mediaType === "audio" && armed()));
  return { arm: () => {
    if (enabled() && sameDocument(shell.mainFrame.url)) until = Date.now() + 30_000;
  }, clear };
}
