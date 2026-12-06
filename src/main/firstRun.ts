import { readFileSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import {
  FIRST_RUN_MARKER_FILENAME,
  FIRST_RUN_MARKER_SCHEMA_VERSION,
  parseFirstRunMarker,
  type FirstRunCompletionMarker,
  type FirstRunCompletionSource,
  type FirstRunMarker,
  type FirstRunPendingMarker,
  type FirstRunState,
} from "../shared/firstRun.js";

export const FIRST_RUN_WINDOW_WIDTH = 760;
export const FIRST_RUN_WINDOW_HEIGHT = 620;
export const FIRST_RUN_BACKGROUND_COLOR = "#0b0c0f";

export const MAIN_WINDOW_WIDTH = 1380;
export const MAIN_WINDOW_HEIGHT = 900;
export const MAIN_WINDOW_MIN_WIDTH = 960;
export const MAIN_WINDOW_MIN_HEIGHT = 600;

interface Rectangle {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ResizableWindow {
  setBounds(bounds: Rectangle, animate?: boolean): void;
  setMinimumSize(width: number, height: number): void;
}

interface FirstRunStoreOptions {
  readonly userDataPath: string;
  /**
   * Snapshot taken before Electron initializes its default session. Without
   * this, Chromium can create Local Storage during app.whenReady() and make a
   * genuinely fresh install look like a legacy Desktop profile.
   */
  readonly legacyDesktopEvidenceAtStartup?: boolean;
  readonly forceOnboarding?: () => boolean;
  readonly now?: () => Date;
}

type MarkerRead =
  | { readonly kind: "missing" }
  | { readonly kind: "invalid" }
  | {
      readonly kind: "valid";
      readonly marker: FirstRunMarker;
    };

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * Whether this file holds at least one provider record.
 *
 * A file's size is not evidence of use: the app writes an empty map the first
 * time it has anywhere to write one, and an empty map means nobody has added
 * a provider. Unreadable or malformed content is not evidence either.
 */
function holdsProviderRecords(path: string): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return false;
    }
    return Object.keys(parsed).length > 0;
  } catch {
    return false;
  }
}

/**
 * Whether this directory holds something the app put there.
 *
 * A lock file is not a saved attachment. Directories a database creates on
 * open therefore prove nothing, so entries that are empty or that every
 * opened database leaves behind do not count.
 */
function directoryHasContent(path: string): boolean {
  try {
    return readdirSync(path, { withFileTypes: true }).some((entry) => {
      if (entry.isDirectory()) return true;
      if (!entry.isFile()) return false;
      try {
        return statSync(join(path, entry.name)).size > 0;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Evidence that this profile was used by an older AgenC Desktop build.
 *
 * Do not broaden this to any file under userData. Chromium creates cache,
 * Preferences and singleton files before the app has meaningfully been used.
 * The CLI's ~/.agenc data is deliberately excluded too: owning the CLI does
 * not mean the user has already seen the desktop experience.
 */
export function hasLegacyDesktopEvidence(
  userDataPath: string,
): boolean {
  if (holdsProviderRecords(join(userDataPath, "provider-keys.json"))) {
    return true;
  }

  const appOwnedDirectories = [
    join(userDataPath, "attachments"),
    join(userDataPath, "recordings"),
    // Chromium's own database. It is opened on the first launch, before
    // anyone has used anything, and opening it writes a lock and a log. Only
    // what the app actually stored in it counts.
    join(userDataPath, "Local Storage", "leveldb"),
  ] as const;

  for (const directory of appOwnedDirectories) {
    if (directoryHasContent(directory)) return true;
  }
  return false
}

/** Main-process owner of the versioned pending/completed marker. */
export class FirstRunStore {
  readonly markerPath: string;

  readonly #userDataPath: string;
  readonly #legacyDesktopEvidenceAtStartup: boolean | undefined;
  readonly #forceOnboarding: () => boolean;
  readonly #now: () => Date;
  #completionInFlight: Promise<void> | null = null;
  #pendingInFlight: Promise<void> | null = null;
  #freshProfileObserved = false;

  constructor(options: FirstRunStoreOptions) {
    this.#userDataPath = options.userDataPath;
    this.#legacyDesktopEvidenceAtStartup =
      options.legacyDesktopEvidenceAtStartup;
    this.markerPath = join(options.userDataPath, FIRST_RUN_MARKER_FILENAME);
    this.#forceOnboarding =
      options.forceOnboarding ??
      (() => process.env.AGENC_FORCE_ONBOARDING === "1");
    this.#now = options.now ?? (() => new Date());
  }

  /** Re-read disk on every call so recreated BrowserWindows get fresh state. */
  async state(): Promise<FirstRunState> {
    const forced = this.#forceOnboarding();

    const marker = await this.#readMarker();
    if (marker.kind === "valid") {
      return {
        needsOnboarding: forced || marker.marker.status === "pending",
        forced,
      };
    }
    // Corrupt and future-version markers need an explicit recovery path. Do
    // not let unrelated legacy evidence silently bless malformed state.
    if (marker.kind === "invalid") {
      return { needsOnboarding: true, forced };
    }

    // BrowserWindow startup can create Local Storage between this method's
    // pre-window call and the renderer's first IPC call. Once this process has
    // authoritatively observed a fresh profile, only a durable marker may
    // change that decision; current-launch Chromium artifacts are not legacy.
    if (this.#freshProfileObserved) {
      try {
        await this.#ensurePending();
      } catch {
        // Keep the in-memory decision and retry the marker on the next read.
      }
      return { needsOnboarding: true, forced };
    }

    const legacyDesktopEvidence =
      this.#legacyDesktopEvidenceAtStartup ??
      hasLegacyDesktopEvidence(this.#userDataPath);
    if (legacyDesktopEvidence) {
      // Migration is best effort. The known legacy evidence is sufficient to
      // avoid interrupting an existing user even if this disk write fails.
      try {
        await this.#ensureCompleted("legacy-install");
      } catch {
        // A later launch retries the atomic migration.
      }
      return { needsOnboarding: forced, forced };
    }

    this.#freshProfileObserved = true;
    // This pending marker is written before BrowserWindow construction. It
    // distinguishes an interrupted current first run from Local Storage left
    // by a genuinely legacy Desktop profile on the next process launch.
    try {
      await this.#ensurePending();
    } catch {
      // The current process still has the authoritative in-memory decision.
    }
    return { needsOnboarding: true, forced };
  }

  /** Idempotently persist completion. Callers must await this before resizing. */
  complete(): Promise<void> {
    return this.#ensureCompleted("onboarding");
  }

  /**
   * The person left setup because Core could not start. Setup is over for
   * this profile: the app opens as it does for anyone whose Core is down,
   * where Settings and the reconnect rescue are.
   */
  openAnyway(): Promise<void> {
    return this.#ensureCompleted("open-anyway");
  }

  /**
   * Restore an incomplete marker when the runtime readiness lease is lost
   * during the completion write. Unlike #ensurePending this intentionally
   * replaces a just-written completed marker.
   */
  async revokeCompletion(): Promise<void> {
    try {
      await this.#completionInFlight;
    } catch {
      // A failed completion already leaves onboarding active; still make the
      // durable state explicit below when possible.
    }
    const marker: FirstRunPendingMarker = {
      schemaVersion: FIRST_RUN_MARKER_SCHEMA_VERSION,
      status: "pending",
      startedAt: this.#now().toISOString(),
    };
    await this.#writeMarker(marker, (winner) => winner.status === "pending");
  }

  #ensurePending(): Promise<void> {
    if (this.#pendingInFlight !== null) return this.#pendingInFlight;

    const operation = this.#writePendingOnce().finally(() => {
      if (this.#pendingInFlight === operation) this.#pendingInFlight = null;
    });
    this.#pendingInFlight = operation;
    return operation;
  }

  #ensureCompleted(source: FirstRunCompletionSource): Promise<void> {
    if (this.#completionInFlight !== null) return this.#completionInFlight;

    const operation = this.#completeOnce(source).finally(() => {
      if (this.#completionInFlight === operation) {
        this.#completionInFlight = null;
      }
    });
    this.#completionInFlight = operation;
    return operation;
  }

  async #completeOnce(source: FirstRunCompletionSource): Promise<void> {
    try {
      await this.#pendingInFlight;
    } catch {
      // Completion gets its own write attempt even if the pending write failed.
    }
    const current = await this.#readMarker();
    if (current.kind === "valid" && current.marker.status === "completed") {
      return;
    }

    const marker: FirstRunCompletionMarker = {
      schemaVersion: FIRST_RUN_MARKER_SCHEMA_VERSION,
      status: "completed",
      completedAt: this.#now().toISOString(),
      source,
    };
    await this.#writeMarker(marker, (winner) => winner.status === "completed");
  }

  async #writePendingOnce(): Promise<void> {
    const current = await this.#readMarker();
    if (current.kind !== "missing") return;

    const marker: FirstRunPendingMarker = {
      schemaVersion: FIRST_RUN_MARKER_SCHEMA_VERSION,
      status: "pending",
      startedAt: this.#now().toISOString(),
    };
    await this.#writeMarker(marker, () => true);
  }

  async #writeMarker(
    marker: FirstRunMarker,
    acceptWinner: (winner: FirstRunMarker) => boolean,
  ): Promise<void> {
    await mkdir(this.#userDataPath, { recursive: true });
    const temporaryPath = `${this.markerPath}.${process.pid}.${randomUUID()}.tmp`;

    try {
      await writeFile(temporaryPath, `${JSON.stringify(marker)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      // Same-directory rename makes readers see either the previous complete
      // file or the new complete file, never partially-written JSON.
      await rename(temporaryPath, this.markerPath);
    } catch (error) {
      // Another writer winning the race is success if it left a valid marker.
      const winner = await this.#readMarker();
      if (winner.kind !== "valid" || !acceptWinner(winner.marker)) throw error;
    } finally {
      await unlink(temporaryPath).catch(() => {});
    }
  }

  async #readMarker(): Promise<MarkerRead> {
    let raw: string;
    try {
      raw = await readFile(this.markerPath, "utf8");
    } catch (error) {
      return errorCode(error) === "ENOENT"
        ? { kind: "missing" }
        : { kind: "invalid" };
    }

    try {
      const marker = parseFirstRunMarker(JSON.parse(raw));
      return marker === null
        ? { kind: "invalid" }
        : { kind: "valid", marker };
    } catch {
      return { kind: "invalid" };
    }
  }
}

/** Center the regular window within, and never beyond, its current display. */
export function mainWindowBoundsForWorkArea(workArea: Rectangle): Rectangle {
  const width = Math.max(1, Math.min(MAIN_WINDOW_WIDTH, workArea.width));
  const height = Math.max(1, Math.min(MAIN_WINDOW_HEIGHT, workArea.height));
  return {
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + Math.floor((workArea.height - height) / 2),
    width,
    height,
  };
}

/**
 * Move out of the compact minimum before applying possibly-clamped bounds,
 * then restore the regular minimum. This avoids an intermediate 960px snap
 * and still behaves on displays whose work area is smaller than that minimum.
 */
export function expandWindowAfterFirstRun(
  window: ResizableWindow,
  workArea: Rectangle,
): void {
  const bounds = mainWindowBoundsForWorkArea(workArea);
  window.setMinimumSize(0, 0);
  window.setBounds(bounds, true);
  window.setMinimumSize(
    Math.min(MAIN_WINDOW_MIN_WIDTH, bounds.width),
    Math.min(MAIN_WINDOW_MIN_HEIGHT, bounds.height),
  );
}
