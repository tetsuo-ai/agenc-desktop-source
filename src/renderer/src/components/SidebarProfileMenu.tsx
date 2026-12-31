/** Compact profile disclosure anchored to the bottom of the app sidebar. */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import type { useAppUpdate } from "../useAppUpdate.js";
import { appUpdateIndicatorLabel, appUpdateProgress, profileUpdateRow, showAppUpdateIndicator } from "../appUpdatePresentation.js";
import { AppUpdateIcon } from "./AppUpdateIcon.js";
import { TelegramAgentsDialog } from "./connections/TelegramAgentsDialog.js";
import { TelegramMark } from "./connections/TelegramSettings.js";

const PROFILE_MENU_ID = "sidebar-profile-menu";
const FEEDBACK_URL = "https://github.com/tetsuo-ai/agenc-desktop-source/issues";

function FeedbackIcon(): ReactNode {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      <path d="M3 4.2c0-.8.6-1.4 1.4-1.4h9.2c.8 0 1.4.6 1.4 1.4v6.7c0 .8-.6 1.4-1.4 1.4H8l-3.2 2.4.5-2.4h-.9c-.8 0-1.4-.6-1.4-1.4V4.2Z" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 6.1h6M6 9h4" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

function SettingsIcon(): ReactNode {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      <circle cx="9" cy="9" r="2.3" fill="none" stroke="currentColor" strokeWidth="1.35" />
      <path d="M9 2.7v1.2m0 10.2v1.2m6.3-6.3h-1.2M3.9 9H2.7m10.8-4.5-.9.9M5.4 12.6l-.9.9m9 0-.9-.9M5.4 5.4l-.9-.9" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
    </svg>
  );
}

const UPDATE_RING_RADIUS = 12.5;
const UPDATE_RING_LENGTH = 2 * Math.PI * UPDATE_RING_RADIUS;

/** Download progress drawn around the update glyph, so it shows outside Settings too. */
function UpdateProgressRing({ percent }: { readonly percent: number }): ReactNode {
  return (
    <svg className="profile-update-ring" viewBox="0 0 28 28" width="28" height="28" aria-hidden="true">
      <circle className="profile-update-ring-track" cx="14" cy="14" r={UPDATE_RING_RADIUS} fill="none" strokeWidth="2" />
      <circle className="profile-update-ring-value" cx="14" cy="14" r={UPDATE_RING_RADIUS} fill="none" strokeWidth="2"
        strokeLinecap="round" transform="rotate(-90 14 14)"
        strokeDasharray={UPDATE_RING_LENGTH.toFixed(3)}
        strokeDashoffset={(UPDATE_RING_LENGTH * (1 - percent / 100)).toFixed(3)} />
    </svg>
  );
}

export function SidebarProfileMenu({
  personName = "",
  avatarImage,
  projectCwd = null,
  onOpenSettings,
  update,
  hasActiveWork,
  hideIndicator,
}: {
  /** The name the person gave in Settings > Profile; empty when none. */
  readonly personName?: string;
  readonly avatarImage: string;
  /** The active project's folder, handed to the Telegram agents dialog as Settings does. */
  readonly projectCwd?: string | null;
  readonly onOpenSettings: () => void;
  readonly update?: ReturnType<typeof useAppUpdate> | null;
  readonly hasActiveWork?: boolean;
  readonly hideIndicator?: boolean;
}): ReactNode {
  const [opener, setOpener] = useState<"profile" | "update" | null>(null);
  const open = opener !== null;
  const [checking, setChecking] = useState(false);
  const [openingPage, setOpeningPage] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const indicatorRef = useRef<HTMLButtonElement>(null);
  const updateRef = useRef<HTMLButtonElement>(null);
  const telegramRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const name = personName.trim();
  const shownName = name.length > 0 ? name : "Profile";

  const appUpdate = update?.state;
  const row = profileUpdateRow(appUpdate, {
    busy: checking ? "check" : update?.busy,
    error: checking ? null : update?.error,
    hasActiveWork,
  });
  const percent = appUpdate?.status === "downloading" && row.right !== "";
  const ready = row.action === "download" || row.action === "download-page" || row.action === "install";

  // Keep a fast check visible here without delaying the rest of the app.
  useEffect(() => {
    if (!checking) return;
    const timer = window.setTimeout(() => setChecking(false), 500);
    return () => window.clearTimeout(timer);
  }, [checking]);

  // A failed page open leaves its reason and retry in the menu.
  useEffect(() => {
    if (!openingPage || (open && update?.busy)) return;
    setOpeningPage(false);
    if (!update?.error && appUpdate?.status === "available") setOpener(null);
  }, [openingPage, open, update?.busy, update?.error, appUpdate?.status]);

  useLayoutEffect(() => {
    if (opener === "update") updateRef.current?.focus();
    if (opener === "profile") telegramRef.current?.focus();
  }, [opener]);

  const run = (action: () => void): void => {
    setOpener(null);
    action();
  };

  /* Focus goes back to the profile button first: the dialog notes the
     focused element as it opens and returns focus there when it closes. */
  const openTelegramAgents = (): void => {
    setOpener(null);
    triggerRef.current?.focus({ preventScroll: true });
    setTelegramOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;

    let dismissed = false;
    const dismiss = (): void => {
      if (dismissed) return;
      dismissed = true;
      setOpener(null);
    };
    const onPointerDown = (event: MouseEvent): void => {
      if (
        !dismissed &&
        event.target instanceof Node &&
        menuRef.current !== null &&
        !menuRef.current.contains(event.target) &&
        !triggerRef.current?.contains(event.target) &&
        !indicatorRef.current?.contains(event.target) &&
        !event.composedPath().includes(menuRef.current) &&
        !(triggerRef.current !== null && event.composedPath().includes(triggerRef.current))
      ) {
        dismiss();
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpener(null);
        const trigger = opener === "update" ? indicatorRef.current ?? triggerRef.current : triggerRef.current;
        trigger?.focus({ preventScroll: true });
      } else if (event.key === "Tab") {
        setOpener(null);
      }
    };

    // Capture observes clicks even when the destination stops propagation.
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("click", onPointerDown, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("click", onPointerDown, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [opener]);

  const moveMenuFocus = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled)',
      ),
    );
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? (current + 1 + items.length) % items.length
            : (current - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  // A double click or held Return must not also activate the next action.
  const pressUpdate = (): void => {
    if (!update || row.waiting) return;
    switch (row.action) {
      case "check":
        setChecking(true);
        void update.check();
        break;
      case "download":
        void update.download();
        break;
      case "download-page":
        setOpeningPage(true);
        void update.download();
        break;
      case "install":
        run(update.install);
        break;
      case "settings":
        run(onOpenSettings);
        break;
    }
  };

  return (
    <div className="profile-menu-wrap">
      <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {open && [row.label, percent ? "" : row.right, row.under].filter(Boolean).join(". ")}
      </span>
      {open && (
        <div
          className="profile-menu"
          id={PROFILE_MENU_ID}
          ref={menuRef}
          role="menu"
          aria-label="Profile"
          onKeyDown={moveMenuFocus}
        >
          <button
            className="profile-menu-item profile-menu-update"
            ref={updateRef}
            type="button"
            role="menuitem"
            aria-disabled={row.waiting || undefined}
            data-ready={ready || undefined}
            onKeyDown={(event) => {
              if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
            }}
            onClick={(event) => { if (event.detail <= 1) pressUpdate(); }}
          >
            <AppUpdateIcon />
            <span className="profile-update-copy">
              <span className="profile-update-line">
                <span>{row.label}</span>
                {row.right && (
                  <span className="profile-update-detail" data-percent={percent || undefined}
                    aria-hidden={percent || undefined} title={row.right}>{row.right}</span>
                )}
              </span>
              {row.under && <span className="profile-update-reason" title={row.under}>{row.under}</span>}
            </span>
          </button>
          <button
            className="profile-menu-item"
            ref={telegramRef}
            type="button"
            role="menuitem"
            onClick={openTelegramAgents}
          >
            <TelegramMark size={18} />
            <span>Telegram agents</span>
          </button>
          <a
            className="profile-menu-item"
            href={FEEDBACK_URL}
            target="_blank"
            rel="noreferrer noopener"
            role="menuitem"
            onClick={() => setOpener(null)}
          >
            <FeedbackIcon />
            <span>Feedback</span>
          </a>
          <button
            className="profile-menu-item"
            type="button"
            role="menuitem"
            onClick={() => run(onOpenSettings)}
          >
            <SettingsIcon />
            <span>Settings</span>
          </button>
        </div>
      )}

      <div className="profile-trigger-row">
        <button
          className={`profile-trigger ${open ? "open" : ""}`}
          ref={triggerRef}
          type="button"
          title={shownName}
          aria-label={name.length > 0 ? `Profile menu for ${name}` : "Profile menu"}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={PROFILE_MENU_ID}
          onClick={() => setOpener(open ? null : "profile")}
        >
          <span className="profile-trigger-avatar">
            <img src={avatarImage} alt="" />
          </span>
          <span className="profile-trigger-name">{shownName}</span>
        </button>
        {!hideIndicator && showAppUpdateIndicator(appUpdate) && (
          <button className={`profile-update-trigger ${appUpdate?.status === "error" ? "is-error" : ""}`}
            ref={indicatorRef}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={PROFILE_MENU_ID}
            data-update-status={appUpdate?.status}
            type="button" title={appUpdateIndicatorLabel(appUpdate)}
            aria-label={`${appUpdateIndicatorLabel(appUpdate)}. Open update menu`}
            onClick={() => opener === "update" ? updateRef.current?.focus() : setOpener("update")}>
            <span className="profile-update-glyph">
              <AppUpdateIcon status={appUpdate?.status} />
            </span>
            {appUpdate?.status === "downloading" && <UpdateProgressRing percent={appUpdateProgress(appUpdate)} />}
          </button>
        )}
      </div>
      {telegramOpen && (
        <TelegramAgentsDialog
          projectCwd={projectCwd}
          onClose={() => setTelegramOpen(false)}
          onOpenSettings={onOpenSettings}
        />
      )}
    </div>
  );
}
