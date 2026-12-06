export interface BrowserMcpRuntimeStartup {
  readonly socketPath?: string | null;
  start(): Promise<string>;
  registerWithDaemon(): Promise<void>;
}

export interface DaemonRuntimeStartup {
  start(): Promise<void>;
}

/**
 * Bind the app-owned MCP endpoint before sessions can request a private binding.
 * In production registerWithDaemon is intentionally a no-op: DaemonBridge
 * attaches session-local capabilities just before the first local prompt.
 * Browser MCP is an optional surface, so a bind or registration failure is
 * reported but must never prevent the daemon from starting.
 */
export async function startDesktopRuntime(options: {
  readonly browserMcp: BrowserMcpRuntimeStartup;
  readonly bridge: DaemonRuntimeStartup;
  readonly report: (message: string) => void;
  /** False once the app began quitting: the daemon must not start after that. */
  readonly stillWanted?: () => boolean;
}): Promise<void> {
  const { browserMcp, bridge, report } = options;
  let status: string;
  try {
    const url = await browserMcp.start();
    await browserMcp.registerWithDaemon();
    status = browserMcp.socketPath
      ? "[browser-mcp] serving private Desktop socket"
      : `[browser-mcp] serving ${url}`;
  } catch (error) {
    status = `[browser-mcp] unavailable: ${String(error)}`;
  }

  // Diagnostics are best-effort too: a broken reporter must not turn an
  // optional browser surface into a daemon-start blocker.
  try {
    report(status);
  } catch {
    // The main-process reporter is console.log; keep this seam fail-open for
    // embedders and tests that provide a custom sink.
  }
  // The browser endpoint bound above can take a moment; a quit in that time
  // must not be followed by a daemon start.
  if (options.stillWanted?.() === false) return;
  await bridge.start();
}
