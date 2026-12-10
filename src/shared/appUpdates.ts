/** Desktop updates are independent of the Core connection and session event stream. */
export type AppUpdateStatus =
  | "unavailable" | "idle" | "checking" | "current" | "available"
  | "downloading" | "downloaded" | "installing" | "error";

export interface AppUpdateProgress {
  readonly percent: number;
  readonly transferred: number;
  readonly total: number;
  readonly bytesPerSecond: number;
}

export interface AppUpdateState {
  readonly revision: number;
  readonly status: AppUpdateStatus;
  readonly currentVersion: string;
  readonly availableVersion: string | null;
  readonly releaseNotes: string | null;
  readonly releaseDate: string | null;
  readonly checkedAt: string | null;
  readonly progress: AppUpdateProgress | null;
  readonly message: string | null;
  readonly canCheck: boolean;
  readonly canDownload: boolean;
  readonly canInstall: boolean;
  /** "test" channels are lab builds pointed at a local feed; releases are signed HTTPS channels. */
  readonly channelKind?: "release" | "test" | null;
  /** Whether AgenC checks on its own at launch and every six hours. False when updates are unavailable. */
  readonly automaticChecks?: boolean;
  /**
   * Whether a verified update found by a check downloads right away, without
   * a click: automatic checks are on and this copy installs in the app. The
   * person still chooses when to relaunch.
   */
  readonly downloadsAutomatically?: boolean;
  /**
   * "in-app" downloads and installs the update; "download-page" opens the page
   * to download it from instead (a Mac copy that cannot replace itself, or one
   * whose in-app install failed).
   */
  readonly installMode?: "in-app" | "download-page";
  /**
   * Why this copy installs from its download page, when it does, for example
   * a Mac copy in a folder it cannot change, or a .deb on a desktop without
   * an administrator password prompt. Absent: the generic explanation.
   */
  readonly installNote?: string | null;
  /**
   * One plain line shown when the last update stayed staged because a program still ran from the app (macOS).
   * Absent or null when nothing held it.
   */
  readonly lastAttemptNote?: string | null;
}
