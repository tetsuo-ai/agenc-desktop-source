import type { WebContents } from "electron";

/** One microphone request per recording activation, from the shell document only. */
export function installVoicePermission(shell: WebContents, document: string): void {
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
  const trusted = (requester: WebContents | null, permission: string, main: boolean, address?: string) =>
    requester === shell && !shell.isDestroyed() && permission === "media" && main &&
    sameDocument(shell.mainFrame.url) && sameDocument(address) && Date.now() < until;
  shell.ipc.handle("agenc:armVoiceCapture", (event) => {
    if (event.senderFrame === shell.mainFrame && sameDocument(event.senderFrame.url)) until = Date.now() + 30_000;
  });
  shell.on("did-start-navigation", (_event, _url, inPlace, main) => {
    if (main && !inPlace) until = 0;
  });
  shell.session.setPermissionRequestHandler((requester, permission, callback, details) => {
    const allow = trusted(requester, permission, details.isMainFrame, details.requestingUrl) &&
      "mediaTypes" in details && (details.securityOrigin === undefined || sameOrigin(details.securityOrigin)) &&
      details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
    if (allow) until = 0;
    callback(allow);
  });
  shell.session.setPermissionCheckHandler((requester, permission, origin, details) =>
    trusted(requester, permission, details.isMainFrame, details.requestingUrl) && details.mediaType === "audio" &&
    (sameOrigin(origin) || sameDocument(origin)) && (details.securityOrigin === undefined || sameOrigin(details.securityOrigin)));
}
