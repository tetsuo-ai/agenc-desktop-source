/**
 * How long the app waits for its runtime to stop. Quitting and "Restart and
 * install" both stop Core the same way (DaemonBridge.stop: the shutdown
 * request, then a wait for the process to exit), so their waits are set here
 * together.
 */

/**
 * How long stopping waits for the app's own Core to exit after it accepts
 * shutdown. Core answers at once and then closes its sessions and releases
 * its locks; a heavy home took 4 s. The app window is already hidden then.
 */
export const DAEMON_EXIT_WAIT_MS = 12_000;

/**
 * How long "Restart and install" waits for the runtime to stop before it gives
 * up and restores it. It covers Core's whole exit wait plus the shutdown
 * request and the browser tools' own stop before it, so an install never fails
 * with "Runtime shutdown timed out" while Core is still exiting normally.
 */
export const UPDATE_SHUTDOWN_DEADLINE_MS = DAEMON_EXIT_WAIT_MS + 8_000;
