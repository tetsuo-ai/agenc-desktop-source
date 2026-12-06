import type { App } from "electron";

/** Call once after ready, before creating windows or starting network work. */
export function configureSystemHostResolver(
  app: Pick<App, "configureHostResolver">,
  platform: NodeJS.Platform,
): void {
  if (platform !== "darwin") return;

  // Electron 33 enables Chromium's built-in resolver by default on macOS.
  // Delegate ordinary DNS to getaddrinfo and the system's mDNSResponder so
  // the network service does not send its own DNS queries to the LAN server.
  // Keep this explicit for the initial service. It is not persistent in
  // Electron 33; configureNetworkPrivacyBeforeReady disables AsyncDns for
  // service initialization and restarts (where this call is not repeated).
  app.configureHostResolver({ enableBuiltInResolver: false });
}
