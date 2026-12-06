import type { App, WebContents } from "electron";

type NetworkPrivacyApp = {
  commandLine: Pick<App["commandLine"], "getSwitchValue" | "appendSwitch">;
  on(event: "web-contents-created", listener: (
    event: unknown,
    contents: Pick<WebContents, "setWebRTCIPHandlingPolicy">,
  ) => void): unknown;
};

/** Call before ready and before creating any web contents. */
export function configureNetworkPrivacyBeforeReady(app: NetworkPrivacyApp, platform: NodeJS.Platform): void {
  if (platform !== "darwin") return;

  // Cover the shell, remote window and all user/agent browser partitions.
  // Suppress private host candidates, including their related addresses;
  // public STUN and TURN connectivity remains available on the default route.
  app.on("web-contents-created", (_event, contents) => {
    contents.setWebRTCIPHandlingPolicy("default_public_interface_only");
  });

  // Chromium 130 creates its mDNS responder even with the policy above and
  // keeps UDP 5353 bound after peers close. Disable that responder too.
  // Never disable obfuscation without the policy: that exposes LAN addresses.
  const features = new Set(app.commandLine.getSwitchValue("disable-features").split(",").filter(Boolean));
  // Electron 33 does not retain configureHostResolver across network-service
  // crashes. Every new service reads kAsyncDns from the process feature list,
  // so disable it before ready to keep using the system resolver on restart.
  features.add("AsyncDns");
  features.add("WebRtcHideLocalIpsWithMdns");
  app.commandLine.appendSwitch("disable-features", [...features].join(","));
}
