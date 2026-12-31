import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import type { AppUpdateState } from "../src/shared/appUpdates.js";
import { appUpdateLabel, appUpdateProgress, showAppUpdateIndicator } from "../src/renderer/src/appUpdatePresentation.js";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const base: AppUpdateState = {
  revision: 1, status: "idle", currentVersion: "0.1.0", availableVersion: null,
  releaseNotes: null, releaseDate: null, checkedAt: null, progress: null,
  message: null, canCheck: true, canDownload: false, canInstall: false,
};

describe("update presentation", () => {
  it("only marks actionable or in-progress states near the profile", () => {
    for (const status of ["available", "downloading", "downloaded", "installing"] as const) {
      expect(showAppUpdateIndicator({ ...base, status })).toBe(true);
    }
    for (const status of ["idle", "checking", "current", "unavailable", "error"] as const) {
      expect(showAppUpdateIndicator({ ...base, status })).toBe(false);
    }
    expect(showAppUpdateIndicator(null)).toBe(false);
    expect(showAppUpdateIndicator({ ...base, status: "error", availableVersion: "0.2.0" })).toBe(true);
    expect(showAppUpdateIndicator({ ...base, status: "error", availableVersion: " " })).toBe(false);
    expect(appUpdateLabel({ ...base, status: "downloaded" })).toBe("Ready to install");
    expect(appUpdateLabel({ ...base, status: "unavailable" })).toBe("Updates unavailable");
  });

  it("clamps invalid progress without claiming completion", () => {
    const withPercent = (percent: number): AppUpdateState => ({
      ...base, progress: { percent, transferred: 0, total: 100, bytesPerSecond: 0 },
    });
    expect(appUpdateProgress(withPercent(Number.NaN))).toBe(0);
    expect(appUpdateProgress(withPercent(-10))).toBe(0);
    expect(appUpdateProgress(withPercent(120))).toBe(100);
    expect(appUpdateProgress(withPercent(43.2))).toBe(43.2);
  });
});

interface HarnessResult {
  readonly lifecycle: {
    readonly initialCalls: Record<string, number>;
    readonly staleInitialIgnored: string;
    readonly indicatorLabel: string | null;
    readonly profileActions: readonly string[];
    readonly menuClosed: boolean;
    readonly menuItems: readonly string[];
    readonly keyboardSettings: string;
    readonly escapeRestored: boolean;
    readonly indicatorHiddenWhenCurrent: boolean;
    readonly indicatorHiddenWhenUnavailable: boolean;
    readonly unavailableReasonVisible: boolean;
    readonly unavailableReasonMuted: boolean;
    readonly blockedRestartReasonVisible: boolean;
    readonly restartFailureVisible: boolean;
    readonly downloadAgainVisible: boolean;
    readonly downloadCalls: number;
    readonly progress: number;
    readonly indicatorProgress: { readonly label: string | null; readonly ring: boolean; readonly filled: number | null };
    readonly indicatorProgressAfterDownload: boolean;
    readonly staleActionIgnored: string;
    readonly blockedInstall: boolean;
    readonly blockedReason: string;
    readonly installCallsBeforeClick: number;
    readonly installing: string;
    readonly checkCalls: number;
    readonly failedCheck: string;
    readonly retried: string;
    readonly releaseNotesText: string;
    readonly unsubscribeCount: number;
    readonly automaticSwitchLabel: string | null;
    readonly automaticSwitchChecked: string | null;
    readonly automaticRequests: readonly boolean[];
    readonly automaticSwitchAfterClick: string | null;
    readonly automaticSwitchHiddenWhenUnavailable: boolean;
  };
  readonly appearances: readonly {
    readonly theme: string;
    readonly fontSize: string;
    readonly buttonHeight: number;
    readonly headingTag: string;
    readonly identityHeadingTag: string;
    readonly bodyRadius: string;
    readonly bodyBorders: readonly string[];
    readonly bodyShadow: string;
    readonly bodyBackground: string;
    readonly oldCardPresent: boolean;
    readonly redundantCopyAbsent: boolean;
    readonly informationalMessageHidden: boolean;
    readonly checkedInTitle: boolean;
    readonly versionInline: boolean;
    readonly foreground: string;
    readonly background: string;
    readonly indicator: {
      readonly atRight: boolean;
      readonly width: number;
      readonly background: string;
      readonly border: string;
      readonly shadow: string;
      readonly glyphWidth: number;
      readonly glyphHeight: number;
      readonly glyphRadius: string;
      readonly glyphBackground: string;
      readonly glyphColor: string;
      readonly iconWidth: number;
    };
  }[];
  readonly narrow: { readonly overflow: boolean; readonly buttonOverflow: boolean };
  readonly nativeKeyboard: { readonly focusedUpdate: boolean; readonly focusOutline: string; readonly focusRadius: string };
  readonly settingsIntegration: {
    readonly sectionHeading: string;
    readonly updateCount: number;
    readonly navEntries: readonly string[];
    readonly initialCalls: Record<string, number>;
    readonly aboutHasUpdate: boolean;
    readonly aboutHasUpdateButton: boolean;
    readonly returnToGeneralHasUpdate: boolean;
    readonly callsAfterNavigation: Record<string, number>;
  };
  readonly appIntegration: {
    readonly focusedUpdate: boolean;
    readonly settingsStayedClosed: boolean;
    readonly reasonShown: boolean;
    readonly selectedSection: string;
    readonly heading: string;
    readonly updateVisible: boolean;
    readonly navHasUpdates: boolean;
    readonly calls: Record<string, number>;
    readonly errors: readonly string[];
  };
  readonly menuFlow: {
    readonly checkingMs: number;
    readonly afterCheck: string;
    readonly afterDownload: string;
    readonly afterInstall: boolean;
    readonly afterPage: boolean;
    readonly failedPage: string;
    readonly calls: readonly number[][];
  };
  readonly downloadPage: {
    readonly hint: boolean;
    readonly releaseKeyHint: boolean;
    readonly buttons: readonly string[];
    readonly downloadCalls: number;
    readonly openedMessage: boolean;
    readonly indicatorLabel: string | null;
  };
  readonly collapsedSidebar: {
    readonly profileIndicatorShown: boolean;
    readonly revealLabel: string | null;
    readonly badge: boolean;
    readonly badgeWidth: number;
    readonly currentLabel: string | null;
    readonly currentBadge: boolean;
  };
  readonly captureDirectory: string;
}

async function runHarness(): Promise<HarnessResult> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-update-ui-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  const captureDirectory = await mkdtemp(join(tmpdir(), "agenc-update-ui-captures-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { useAppUpdate } from "./src/renderer/src/useAppUpdate.ts";
          import { UpdateSettings } from "./src/renderer/src/components/UpdateSettings.tsx";
          import { SidebarProfileMenu } from "./src/renderer/src/components/SidebarProfileMenu.tsx";
          import { SettingsView } from "./src/renderer/src/components/SettingsView.tsx";
          import { loadSettings } from "./src/renderer/src/settings.ts";
          import { App } from "./src/renderer/src/App.tsx";
          import { installDevMock } from "./src/renderer/src/devMock.ts";
          import "@xterm/xterm/css/xterm.css";
          const base = ${JSON.stringify(base)};
          const calls = { snapshot: 0, check: 0, download: 0, install: 0 };
          const listeners = new Set();
          const actions = [];
          const automaticRequests = [];
          const pending = {};
          let latest;
          let unsubscribed = 0;
          window.agenc = {
            platform: "darwin",
            onGrokOauthProgress: () => () => {},
            appUpdateState: () => { calls.snapshot++; return new Promise((resolve) => { pending.snapshot = resolve; }); },
            onAppUpdateState: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); unsubscribed++; }; },
            checkForAppUpdates: () => { calls.check++; return new Promise((resolve, reject) => { pending.check = { resolve, reject }; }); },
            downloadAppUpdate: () => { calls.download++; return new Promise((resolve) => { pending.download = resolve; }); },
            installAppUpdate: () => { calls.install++; return Promise.resolve({ ...base, revision: 5, status: "installing", availableVersion: "0.2.0", canCheck: false }); },
            setAppUpdateAutomaticChecks: (enabled) => { automaticRequests.push(enabled);
              return Promise.resolve({ ...latest.state, revision: latest.state.revision + 0.1, automaticChecks: enabled }); },
          };
          let root = createRoot(document.getElementById("root"));
          function Harness({ active = false }) {
            const update = useAppUpdate();
            latest = update;
            return <>
              <aside className="app-sidebar" style={{ width: 260, marginBottom: 24 }}>
                <SidebarProfileMenu avatarImage=""
                  update={update} hasActiveWork={active}
                  onOpenSettings={() => actions.push("settings")} />
              </aside>
              <UpdateSettings state={update.state} busy={update.busy} error={update.error} appVersion="0.1.0"
                hasActiveWork={active} onCheck={() => void update.check()}
                onDownload={() => void update.download()} onInstall={() => void update.install()}
                onSetAutomaticChecks={(enabled) => void update.setAutomaticChecks(enabled)} />
            </>;
          }
          const render = (active = false) => flushSync(() => root.render(<Harness active={active} />));
          const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const emit = async (state) => { for (const listener of listeners) listener(state); await settle(); };
          const button = (text) => Array.from(document.querySelectorAll("button")).find(el => el.textContent.trim() === text);
          const body = () => document.querySelector(".app-updates").textContent;
          // As the controller reports a new version: with no message, since the status line says it.
          const available = { ...base, revision: 2, status: "available", availableVersion: "0.2.0", canDownload: true,
            automaticChecks: true, message: null,
            releaseNotes: "Smaller menus.\n<script>neverExecute()</script>", checkedAt: "2026-09-05T12:00:00Z" };
          // Resolve transparency against the actual ancestor stack instead of
          // treating transparent borders/surfaces as opaque black.
          const paintedBackground = (element) => {
            const layers = [];
            for (let parent = element; parent; parent = parent.parentElement) {
              const channels = getComputedStyle(parent).backgroundColor.match(/[\d.]+/g)?.map(Number);
              if (channels?.length >= 3) layers.push([...channels.slice(0, 3), channels[3] ?? 1]);
            }
            let result = [255, 255, 255];
            for (const [r, g, b, alpha] of layers.reverse()) {
              result = [r, g, b].map((channel, index) => channel * alpha + result[index] * (1 - alpha));
            }
            return "rgb(" + result.map(Math.round).join(", ") + ")";
          };
          let nativeActionCount = 0;
          const appCalls = { check: 0, download: 0, install: 0 };
          const appErrors = [];
          render();
          window.__UPDATE_HARNESS = {
            lifecycle: async () => {
              await settle();
              const initialCalls = { ...calls };
              await emit(available);
              pending.snapshot(base);
              await settle();
              const staleInitialIgnored = latest.state.status;
              const indicatorLabel = document.querySelector(".profile-update-trigger").getAttribute("aria-label");
              document.querySelector(".profile-update-trigger").click();
              await settle();
              const menuItems = Array.from(document.querySelectorAll('[role="menuitem"]'))
                .map(el => (el.querySelector(".profile-update-line > span") ?? el).textContent.trim());
              if (!document.activeElement.matches(".profile-menu-update")) throw Error("The indicator missed the update row");
              document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
              document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
              document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
              const keyboardSettings = document.activeElement.textContent.trim();
              document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
              await settle();
              const escapeRestored = document.activeElement === document.querySelector(".profile-update-trigger");
              document.querySelector(".profile-trigger").click();
              await settle();
              const settingsItem = Array.from(document.querySelectorAll('[role="menuitem"]')).find(el => el.textContent.trim() === "Settings");
              settingsItem.click();
              await settle();
              const menuClosed = document.querySelector('[role="menu"]') === null;
              const automaticSwitch = () => document.querySelector('.app-updates [role="switch"]');
              const automaticSwitchLabel = automaticSwitch() === null ? null
                : document.getElementById(automaticSwitch().getAttribute("aria-labelledby"))?.textContent ?? null;
              const automaticSwitchChecked = automaticSwitch()?.getAttribute("aria-checked") ?? null;
              automaticSwitch()?.click();
              await settle();
              const automaticSwitchAfterClick = automaticSwitch()?.getAttribute("aria-checked") ?? null;
              automaticSwitch()?.click();
              await settle();
              button("Download update").click();
              button("Download update")?.click();
              await settle();
              const downloadCalls = calls.download;
              await emit({ ...available, revision: 3, status: "downloading", canCheck: false, canDownload: false,
                progress: { percent: 43, transferred: 43, total: 100, bytesPerSecond: 10 } });
              const progress = document.querySelector("progress").value;
              // The profile indicator shows the same progress wherever the person is in the app.
              const ringArc = document.querySelector(".profile-update-trigger .profile-update-ring-value");
              const indicatorProgress = {
                label: document.querySelector(".profile-update-trigger")?.getAttribute("aria-label") ?? null,
                ring: ringArc !== null,
                filled: ringArc === null ? null
                  : Math.round(100 * (1 - Number(ringArc.getAttribute("stroke-dashoffset")) / Number(ringArc.getAttribute("stroke-dasharray")))),
              };
              pending.download(available);
              await settle();
              const staleActionIgnored = latest.state.status;
              // The controller clears the message when a download completes.
              await emit({ ...available, revision: 4, status: "downloaded", canDownload: false, canInstall: true, message: null });
              const indicatorProgressAfterDownload = document.querySelector(".profile-update-ring-value") !== null;
              render(true);
              await settle();
              const blockedInstall = button("Restart and install").disabled;
              const blockedReason = document.getElementById("app-updates-active-work").textContent;
              button("Restart and install").click();
              const installCallsBeforeClick = calls.install;
              render(false);
              await settle();
              button("Restart and install").click();
              await settle();
              const installing = latest.state.status;
              await emit({ ...base, revision: 6, status: "error", message: "The update server is unavailable." });
              button("Check for updates").click();
              button("Check for updates")?.click();
              await settle();
              const checkCalls = calls.check;
              pending.check.reject(new Error("Connection interrupted. Try again."));
              await settle();
              const failedCheck = body();
              button("Check for updates").click();
              await settle();
              pending.check.resolve({ ...base, revision: 8, status: "current" });
              await settle();
              const retried = latest.state.status;
              const indicatorHiddenWhenCurrent = document.querySelector(".profile-update-trigger") === null;
              const unavailableReason = "Automatic updates are available in the installed release build.";
              await emit({ ...base, revision: 9, status: "unavailable", canCheck: false, message: unavailableReason });
              const indicatorHiddenWhenUnavailable = document.querySelector(".profile-update-trigger") === null;
              const automaticSwitchHiddenWhenUnavailable = document.querySelector('.app-updates [role="switch"]') === null;
              // A disabled button with its reason only in a tooltip tells the
              // user nothing; the reason is text they can read and act on.
              const unavailableReasonVisible = body().includes(unavailableReason);
              const unavailableReasonMuted = Array.from(document.querySelectorAll(".app-updates-message"))
                .some(el => el.textContent === unavailableReason && !el.classList.contains("is-error"));
              const blockedRestartReason = "Close terminal tabs before restarting so their processes are not interrupted.";
              await emit({ ...available, revision: 10, status: "downloaded", canDownload: false, canInstall: true, message: blockedRestartReason });
              const blockedRestartReasonVisible = body().includes(blockedRestartReason);
              const restartFailure = "Could not safely restart AgenC. Check active work and try again.";
              await emit({ ...available, revision: 11, status: "downloaded", canDownload: false, canInstall: true, message: restartFailure });
              const restartFailureVisible = body().includes(restartFailure);
              // "available" carries a message only when the person has something to do, such as
              // downloading again after the package no longer matched (#430): it is shown, not as an error.
              const downloadAgain = "The downloaded update no longer matched the verified release, so it was discarded and nothing was installed. Download the update again.";
              await emit({ ...available, revision: 11.5, message: downloadAgain });
              const downloadAgainVisible = Array.from(document.querySelectorAll(".app-updates-message"))
                .some(el => el.textContent === downloadAgain && !el.classList.contains("is-error"));
              await emit({ ...available, revision: 12 });
              const releaseNotesText = document.querySelector(".app-updates-release p").textContent;
              const profileActions = [...actions];
              root.unmount();
              await settle();
              const unsubscribeCount = unsubscribed;
              root = createRoot(document.getElementById("root"));
              render();
              await settle();
              await emit({ ...available, revision: 13 });
              return { initialCalls, staleInitialIgnored, indicatorLabel, profileActions, menuClosed, menuItems, keyboardSettings, escapeRestored,
                indicatorHiddenWhenCurrent, indicatorHiddenWhenUnavailable, unavailableReasonVisible, unavailableReasonMuted,
                blockedRestartReasonVisible, restartFailureVisible, downloadAgainVisible, downloadCalls, progress,
                staleActionIgnored, blockedInstall, blockedReason, installCallsBeforeClick, installing, checkCalls, failedCheck,
                retried, releaseNotesText, unsubscribeCount, indicatorProgress, indicatorProgressAfterDownload, automaticSwitchLabel, automaticSwitchChecked,
                automaticRequests: [...automaticRequests], automaticSwitchAfterClick, automaticSwitchHiddenWhenUnavailable };
            },
            // macOS without a Developer ID: the app checks the signed feed
            // and its update action opens agenc.ag instead of downloading.
            downloadPageMode: async () => {
              const manual = { ...available, revision: 30, installMode: "download-page", message: null, channelKind: "release" };
              await emit(manual);
              const hint = body().includes("On this Mac, new versions are installed by downloading them from agenc.ag.");
              const releaseKeyHint = body().includes("verified before anything is downloaded or installed");
              const buttons = Array.from(document.querySelectorAll(".app-updates button:not([role=switch])")).map(el => el.textContent.trim());
              const before = calls.download;
              button("Download from agenc.ag").click();
              await settle();
              const downloadCalls = calls.download - before;
              pending.download({ ...manual, revision: 31, message: "The download page for AgenC 0.2.0 is open in your browser." });
              await settle();
              const openedMessage = body().includes("The download page for AgenC 0.2.0 is open in your browser.");
              const indicatorLabel = document.querySelector(".profile-update-trigger")?.getAttribute("aria-label") ?? null;
              await emit({ ...available, revision: 32 });
              return { hint, releaseKeyHint, buttons, downloadCalls, openedMessage, indicatorLabel };
            },
            menuFlow: async () => {
              const row = () => document.querySelector(".profile-menu-update");
              const label = () => row()?.querySelector(".profile-update-line > span")?.textContent;
              const twice = () => { const item = row(); item.click(); item.click(); };
              const counts = [];
              const start = { ...calls };
              const record = () => counts.push(["check", "download", "install"].map(key => calls[key] - start[key]));
              await emit({ ...base, revision: 33 });
              document.querySelector(".profile-trigger").click();
              await settle();
              const begin = performance.now();
              twice();
              pending.check.resolve({ ...available, revision: 34 });
              await settle();
              if (label() !== "Checking for updates") throw Error("Fast check skipped the waiting state");
              while (label() === "Checking for updates" && performance.now() - begin < 2000) await settle();
              const checkingMs = performance.now() - begin;
              const afterCheck = label();
              record();
              twice();
              await emit({ ...available, revision: 35, status: "downloading", progress: { percent: 43 } });
              const afterDownload = row().querySelector(".profile-update-detail").textContent;
              twice();
              record();
              pending.download({ ...available, revision: 36, status: "downloaded", canInstall: true, canDownload: false });
              await settle();
              twice();
              await settle();
              const afterInstall = !row();
              record();
              await emit({ ...available, revision: 37, installMode: "download-page" });
              document.querySelector(".profile-trigger").click();
              await settle();
              twice();
              pending.download({ ...available, revision: 38, installMode: "download-page", status: "error", message: "Could not open the page." });
              await settle();
              const failedPage = row().querySelector(".profile-update-reason").textContent;
              record();
              twice();
              pending.download({ ...available, revision: 39, installMode: "download-page" });
              await settle();
              const afterPage = !row();
              record();
              await emit({ ...available, revision: 40 });
              return { checkingMs, afterCheck, afterDownload, afterInstall, failedPage, afterPage, calls: counts };
            },
            appearance: async (theme) => {
              document.documentElement.className = theme;
              await settle();
              const updateBody = document.querySelector(".app-updates-body");
              const desc = document.querySelector(".app-updates-status-title");
              const nameRect = document.querySelector(".app-updates-identity h3").getBoundingClientRect();
              const version = document.querySelector(".app-updates-identity > span");
              const versionRect = version.getBoundingClientRect();
              const bodyStyle = getComputedStyle(updateBody);
              const indicator = document.querySelector(".profile-update-trigger");
              const indicatorStyle = getComputedStyle(indicator);
              const glyph = indicator.querySelector(".profile-update-glyph");
              const glyphStyle = getComputedStyle(glyph);
              const row = document.querySelector(".profile-trigger-row").getBoundingClientRect();
              const indicatorRect = indicator.getBoundingClientRect();
              return { theme, fontSize: getComputedStyle(desc).fontSize,
                buttonHeight: button("Check for updates").getBoundingClientRect().height,
                headingTag: document.getElementById("app-updates-heading").tagName,
                identityHeadingTag: document.querySelector(".app-updates-identity > :first-child").tagName,
                bodyRadius: bodyStyle.borderRadius,
                bodyBorders: [bodyStyle.borderTopWidth, bodyStyle.borderRightWidth, bodyStyle.borderBottomWidth, bodyStyle.borderLeftWidth],
                bodyShadow: bodyStyle.boxShadow, bodyBackground: bodyStyle.backgroundColor,
                oldCardPresent: document.querySelector(".app-updates-card") !== null,
                redundantCopyAbsent: document.querySelector(".app-updates-intro,.app-updates-note,.app-updates-checked") === null,
                informationalMessageHidden: document.querySelector(".app-updates-message") === null,
                checkedInTitle: button("Check for updates").title.startsWith("Last checked "),
                versionInline: version.textContent === "v0.1.0" && Math.abs(nameRect.top - versionRect.top) < 4 && versionRect.left > nameRect.right,
                foreground: getComputedStyle(desc).color, background: paintedBackground(desc),
                indicator: { atRight: Math.abs(indicatorRect.right - row.right) <= 1,
                  width: indicatorRect.width, background: indicatorStyle.backgroundColor,
                  border: indicatorStyle.borderWidth, shadow: indicatorStyle.boxShadow,
                  glyphWidth: glyph.getBoundingClientRect().width, glyphHeight: glyph.getBoundingClientRect().height,
                  glyphRadius: glyphStyle.borderRadius, glyphBackground: glyphStyle.backgroundColor,
                  glyphColor: glyphStyle.color, iconWidth: glyph.querySelector("svg").getBoundingClientRect().width } };
            },
            narrow: async () => {
              await settle();
              const section = document.querySelector(".app-updates").getBoundingClientRect();
              return { overflow: document.documentElement.scrollWidth > window.innerWidth,
                buttonOverflow: Array.from(document.querySelectorAll(".app-updates button")).some(el => el.getBoundingClientRect().right > section.right + 1) };
            },
            prepareNativeKeyboard: async () => {
              nativeActionCount = actions.length;
              document.querySelector(".profile-trigger").focus();
              await settle();
            },
            nativeKeyboardResult: async () => {
              await settle();
              return { focusedUpdate: actions.length === nativeActionCount && document.activeElement.matches(".profile-menu-update") };
            },
            settingsIntegration: async () => {
              const integratedCalls = { check: 0, download: 0, install: 0 };
              const noop = () => {};
              flushSync(() => root.render(<SettingsView
                snapshot={{ providers: [], defaultProvider: "meta", defaultModel: "muse-spark-1.3",
                  appVersion: "0.1.0", status: "connected", statusDetail: null, socketPath: "/tmp/mock.sock",
                  agencHome: "/tmp/agenc-mock", uptimeMs: 1000 }}
                settings={loadSettings()} avatarChoice={{ kind: "default", index: 2 }}
                initialSection="general" onChangeSettings={noop} onChangeAvatar={noop}
                onReconnect={noop} onReloadDaemon={noop} openaiAuthMode={null} openaiAuthModeKnown={true}
                credentialGeneration={0} openaiCredentialGeneration={0} onProviderCredentialChanged={noop}
                onOpenAiAuthRefresh={async () => {}} onBack={noop} appUpdate={available}
                onCheckAppUpdate={() => integratedCalls.check++} onDownloadAppUpdate={() => integratedCalls.download++}
                onInstallAppUpdate={() => integratedCalls.install++} />));
              await settle();
              const sectionHeading = document.querySelector(".settings-scroll > h1").textContent;
              const updateCount = document.querySelectorAll(".settings-scroll .app-updates").length;
              const navEntries = Array.from(document.querySelectorAll(".settings-nav .side-item .label")).map(el => el.textContent);
              const initialCalls = { ...integratedCalls };
              const navButton = (text) => Array.from(document.querySelectorAll(".settings-nav button")).find(el => el.textContent.trim() === text);
              navButton("About").click();
              await settle();
              const aboutHasUpdate = document.querySelector(".app-updates") !== null;
              const aboutHasUpdateButton = Array.from(document.querySelectorAll(".settings-scroll button")).some(el => /updates/i.test(el.textContent));
              navButton("General").click();
              await settle();
              const returnToGeneralHasUpdate = document.querySelector(".app-updates") !== null;
              document.querySelector(".app-updates")?.scrollIntoView({ block: "center" });
              await settle();
              return { sectionHeading, updateCount, navEntries, initialCalls, aboutHasUpdate, aboutHasUpdateButton,
                returnToGeneralHasUpdate, callsAfterNavigation: { ...integratedCalls } };
            },
            startAppIntegration: async () => {
              flushSync(() => root.render(null));
              localStorage.clear();
              localStorage.setItem("agenc-desktop:app-theme", "dark");
              localStorage.setItem("agenc-desktop:last-cwd", "/home/demo/projects/agenc-desktop");
              localStorage.setItem("agenc-desktop:default-project-mode", "project");
              installDevMock();
              window.agenc.platform = "darwin";
              window.agenc.workspaceTrusted = async () => true;
              for (const [name, action] of [["checkForAppUpdates", "check"], ["downloadAppUpdate", "download"], ["installAppUpdate", "install"]]) {
                window.agenc[name] = async () => { appCalls[action]++; return available; };
              }
              addEventListener("error", event => { if (event.error) appErrors.push(String(event.error)); });
              addEventListener("unhandledrejection", event => appErrors.push(String(event.reason)));
              window.__mockAppUpdate({ ...available, revision: 12,
                releaseNotes: "Smoother navigation and a more consistent desktop interface." });
              flushSync(() => root.render(<App />));
              await settle();
            },
            appIndicatorPoint: () => {
              const indicator = document.querySelector(".profile-update-trigger");
              if (!indicator) return null;
              const rect = indicator.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0
                ? { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) } : null;
            },
            appIntegrationResult: async () => {
              await settle();
              const focusedUpdate = document.activeElement.matches(".profile-menu-update") &&
                document.activeElement.textContent.includes("Download update");
              const settingsStayedClosed = !document.querySelector(".settings-nav");
              const message = "Updates require an installed copy.";
              window.__mockAppUpdate({ ...base, status: "unavailable", revision: 13, canCheck: false, message });
              await settle();
              document.querySelector(".profile-menu-update").click();
              await settle();
              const reasonShown = document.querySelector(".app-updates-message")?.textContent === message;
              const updateRect = document.querySelector(".app-updates")?.getBoundingClientRect();
              return { focusedUpdate, settingsStayedClosed, reasonShown, selectedSection: document.querySelector(".settings-nav .side-item.active")?.textContent.trim() ?? "",
                heading: document.querySelector(".settings-scroll > h1")?.textContent ?? "",
                updateVisible: !!updateRect && updateRect.top >= 0 && updateRect.bottom <= innerHeight,
                navHasUpdates: Array.from(document.querySelectorAll(".settings-nav .label")).some(el => el.textContent === "Updates"),
                calls: { ...appCalls }, errors: [...appErrors] };
            },
            // A hidden sidebar hides the profile indicator; the button that
            // brings the sidebar back carries the update instead.
            collapsedSidebar: async () => {
              flushSync(() => root.render(null));
              localStorage.setItem("agenc-desktop:sidebar-hidden", "1");
              window.__mockAppUpdate({ ...available, revision: 20 });
              flushSync(() => root.render(<App />));
              let reveal = null;
              for (let attempt = 0; attempt < 40 && reveal === null; attempt++) {
                await settle();
                reveal = document.querySelector("button.sidebar-reveal");
              }
              // Reachable means a pointer at its centre lands on it.
              const indicator = document.querySelector(".profile-update-trigger");
              const box = indicator?.getBoundingClientRect();
              const hit = box && box.width > 0 ? document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) : null;
              const profileIndicatorShown = !!indicator && !!hit && indicator.contains(hit);
              const badge = reveal?.querySelector(".sidebar-reveal-badge") ?? null;
              return { profileIndicatorShown, revealLabel: reveal?.getAttribute("aria-label") ?? null, badge: badge !== null,
                badgeWidth: badge?.getBoundingClientRect().width ?? 0 };
            },
            collapsedSidebarCurrent: async () => {
              window.__mockAppUpdate({ ...base, revision: 21, status: "current" });
              await settle();
              const reveal = document.querySelector("button.sidebar-reveal");
              return { currentLabel: reveal?.getAttribute("aria-label") ?? null, currentBadge: !!reveal?.querySelector(".sidebar-reveal-badge") };
            },
          };
        `,
        resolveDir: repoRoot, sourcefile: "update-ui-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
      loader: { ".png": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".woff": "dataurl", ".woff2": "dataurl" },
    });
    await writeFile(htmlPath, `<!doctype html><html><head><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}">
      <link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}">
      <style>body { padding: 18px; } #root { max-width: 580px; margin: 0 auto; } .app-sidebar { position: relative; height: auto; }
      body.integrated { padding: 0; } body.integrated #root { max-width: none; margin: 0; height: 100%; }
      body.real-app .app-sidebar { height: 100%; }
      body:not(.integrated) .profile-menu { top: 100%; bottom: auto !important; } .app-sidebar { padding: 0; }</style></head>
      <body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const { app, BrowserWindow } = require("electron");
      const { writeFile } = require("node:fs/promises");
      const { join } = require("node:path");
      app.setPath("userData", process.env.UPDATE_UI_PROFILE);
      app.commandLine.appendSwitch("disable-gpu");
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 780, height: 780, show: false,
          webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
        win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
          callback({ cancel: /^(https?|wss?|agenc-media):/i.test(details.url) });
        });
        const capture = async (name) => {
          // React can commit before Chromium composites the next frame; also
          // let the production 360ms entry transition finish before review.
          await new Promise(resolve => setTimeout(resolve, 400));
          await writeFile(join(process.env.UPDATE_UI_CAPTURES, name + ".png"), (await win.webContents.capturePage()).toPNG());
        };
        try {
          await win.loadFile(process.env.UPDATE_UI_HTML);
          const lifecycle = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.lifecycle())()", true);
          const downloadPage = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.downloadPageMode())()", true);
          const menuFlow = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.menuFlow())()", true);
          const appearances = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-glass theme-dark"]) {
            appearances.push(await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.appearance(" + JSON.stringify(theme) + "))()", true));
            await capture("updates-" + (theme || "light").replaceAll(" ", "-"));
          }
          win.setContentSize(360, 600);
          const narrow = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.narrow())()", true);
          await capture("updates-narrow");
          await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.prepareNativeKeyboard())()", true);
          win.webContents.focus();
          win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
          const focus = await win.webContents.executeJavaScript("(() => { const style = getComputedStyle(document.querySelector('.profile-update-trigger')); return { focusOutline: style.outlineWidth, focusRadius: style.borderRadius }; })()", true);
          win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Space" });
          win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Space" });
          const nativeKeyboard = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.nativeKeyboardResult())()", true);
          Object.assign(nativeKeyboard, focus);
          win.setContentSize(1100, 780);
          await win.webContents.executeJavaScript("(() => { document.body.classList.add('integrated'); document.documentElement.className = 'theme-dark'; })()", true);
          const settingsIntegration = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.settingsIntegration())()", true);
          await capture("settings-general-dark");
          await win.webContents.executeJavaScript("(async () => { document.body.classList.add('real-app'); await window.__UPDATE_HARNESS.startAppIntegration(); })()", true);
          let point;
          for (let attempt = 0; attempt < 40; attempt++) {
            point = await win.webContents.executeJavaScript("(() => window.__UPDATE_HARNESS.appIndicatorPoint())()", true);
            if (point) break;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          if (!point) throw new Error("App update indicator did not mount");
          await capture("app-profile-indicator-dark");
          win.webContents.sendInputEvent({ type: "mouseMove", ...point });
          win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
          win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
          await capture("app-profile-update-menu-dark");
          const appIntegration = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.appIntegrationResult())()", true);
          await capture("app-settings-general-dark");
          const collapsedWithUpdate = await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.collapsedSidebar())()", true);
          await capture("app-collapsed-sidebar-update-dark");
          const collapsedSidebar = { ...collapsedWithUpdate,
            ...(await win.webContents.executeJavaScript("(async () => window.__UPDATE_HARNESS.collapsedSidebarCurrent())()", true)) };
          process.stdout.write("UPDATE_UI_RESULT:" + JSON.stringify({ lifecycle, menuFlow, appearances, narrow, nativeKeyboard, settingsIntegration, appIntegration,
            downloadPage, collapsedSidebar, captureDirectory: process.env.UPDATE_UI_CAPTURES }) + "\n");
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack ? error.stack : error)); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", UPDATE_UI_PROFILE: profilePath, UPDATE_UI_HTML: htmlPath,
          UPDATE_UI_CAPTURES: captureDirectory },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Update UI harness timed out.\n${stderr}`)); }, 20_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error(`Update UI harness exited with ${String(code)}.\n${stderr}`));
        else resolveOutput(stdout);
      });
    });
    const line = output.split("\n").find(entry => entry.startsWith("UPDATE_UI_RESULT:"));
    if (line === undefined) throw new Error(`Missing update UI result.\n${output}`);
    return JSON.parse(line.slice("UPDATE_UI_RESULT:".length)) as HarnessResult;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function contrast(foreground: string, background: string): number {
  const luminance = (color: string): number => {
    const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
    const linear = channels.map(channel => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return (linear[0] ?? 0) * 0.2126 + (linear[1] ?? 0) * 0.7152 + (linear[2] ?? 0) * 0.0722;
  };
  const a = luminance(foreground), b = luminance(background);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe.skipIf(process.platform === "linux")("rendered updater lifecycle", () => {
  it("shares state across profile and settings, rejects stale responses, and requires explicit actions", async () => {
    const result = await runHarness();
    expect(result.lifecycle.initialCalls).toEqual({ snapshot: 1, check: 0, download: 0, install: 0 });
    expect(result.lifecycle.staleInitialIgnored).toBe("available");
    expect(result.lifecycle.indicatorLabel).toBe("Update available. Open update menu");
    expect(result.lifecycle.profileActions).toEqual(["settings"]);
    expect(result.lifecycle.menuClosed).toBe(true);
    // No AgenC account: the menu has no sign-in. The popup has no name row (a tester's choice: the name shows
    // once, on the button); the first item offers the update.
    expect(result.lifecycle.menuItems).toEqual(["Download update", "Telegram agents", "Feedback", "Settings"]);
    expect(result.lifecycle.keyboardSettings).toBe("Settings");
    expect(result.lifecycle.escapeRestored).toBe(true);
    expect(result.lifecycle.indicatorHiddenWhenCurrent).toBe(true);
    expect(result.lifecycle.indicatorHiddenWhenUnavailable).toBe(true);
    expect(result.lifecycle.unavailableReasonVisible).toBe(true);
    expect(result.lifecycle.unavailableReasonMuted).toBe(true);
    expect(result.lifecycle.blockedRestartReasonVisible).toBe(true);
    expect(result.lifecycle.restartFailureVisible).toBe(true);
    expect(result.lifecycle.downloadAgainVisible).toBe(true);
    expect(result.lifecycle.downloadCalls).toBe(1);
    expect(result.lifecycle.progress).toBe(43);
    expect(result.lifecycle.indicatorProgress).toEqual({ label: "Downloading update, 43%. Open update menu", ring: true, filled: 43 });
    expect(result.lifecycle.indicatorProgressAfterDownload).toBe(false);
    expect(result.lifecycle.staleActionIgnored).toBe("downloading");
    expect(result.lifecycle.blockedInstall).toBe(true);
    expect(result.lifecycle.blockedReason).toContain("Finish or stop active tasks");
    expect(result.lifecycle.installCallsBeforeClick).toBe(0);
    expect(result.lifecycle.installing).toBe("installing");
    expect(result.lifecycle.checkCalls).toBe(1);
    expect(result.lifecycle.failedCheck).toContain("Connection interrupted. Try again.");
    expect(result.lifecycle.retried).toBe("current");
    expect(result.lifecycle.releaseNotesText).toContain("<script>neverExecute()</script>");
    expect(result.lifecycle.unsubscribeCount).toBe(1);
    expect(result.lifecycle.automaticSwitchLabel).toBe("Check for updates automatically");
    expect(result.lifecycle.automaticSwitchChecked).toBe("true");
    expect(result.lifecycle.automaticSwitchAfterClick).toBe("false");
    expect(result.lifecycle.automaticRequests).toEqual([false, true]);
    expect(result.lifecycle.automaticSwitchHiddenWhenUnavailable).toBe(true);
    for (const appearance of result.appearances) {
      expect(appearance.fontSize).toBe("12px");
      expect(appearance.buttonHeight).toBeLessThanOrEqual(32);
      expect(appearance.headingTag).toBe("H2");
      expect(appearance.identityHeadingTag).toBe("H3");
      expect(appearance.bodyRadius).toBe("0px");
      expect(appearance.bodyBorders).toEqual(["0px", "0px", "0px", "0px"]);
      expect(appearance.bodyShadow).toBe("none");
      expect(appearance.bodyBackground).toBe("rgba(0, 0, 0, 0)");
      expect(appearance.oldCardPresent).toBe(false);
      expect(appearance.redundantCopyAbsent).toBe(true);
      expect(appearance.informationalMessageHidden).toBe(true);
      expect(appearance.checkedInTitle).toBe(true);
      expect(appearance.versionInline).toBe(true);
      expect(contrast(appearance.foreground, appearance.background)).toBeGreaterThanOrEqual(4.5);
      expect(appearance.indicator.atRight).toBe(true);
      expect(appearance.indicator.width).toBe(28);
      expect(appearance.indicator.background).toBe("rgba(0, 0, 0, 0)");
      expect(appearance.indicator.border).toBe("0px");
      expect(appearance.indicator.shadow).toBe("none");
      expect(appearance.indicator.glyphWidth).toBe(20);
      expect(appearance.indicator.glyphHeight).toBe(20);
      expect(appearance.indicator.glyphRadius).toBe("50%");
      expect(appearance.indicator.iconWidth).toBe(13);
      expect(contrast(appearance.indicator.glyphColor, appearance.indicator.glyphBackground)).toBeGreaterThanOrEqual(3);
    }
    expect(result.narrow).toEqual({ overflow: false, buttonOverflow: false });
    expect(result.menuFlow.checkingMs).toBeGreaterThanOrEqual(500);
    expect(result.menuFlow).toMatchObject({
      afterCheck: "Download update", afterDownload: "43%", afterInstall: true, afterPage: true,
      failedPage: "Could not open the page.",
      calls: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 2, 1], [1, 3, 1]],
    });
    expect(result.nativeKeyboard.focusedUpdate).toBe(true);
    expect(parseFloat(result.nativeKeyboard.focusOutline)).toBeGreaterThan(0);
    expect(result.nativeKeyboard.focusRadius).toBe("50%");
    expect(result.settingsIntegration.sectionHeading).toBe("General");
    expect(result.settingsIntegration.updateCount).toBe(1);
    expect(result.settingsIntegration.navEntries).toContain("General");
    expect(result.settingsIntegration.navEntries).not.toContain("Updates");
    expect(result.settingsIntegration.initialCalls).toEqual({ check: 0, download: 0, install: 0 });
    expect(result.settingsIntegration.aboutHasUpdate).toBe(false);
    expect(result.settingsIntegration.aboutHasUpdateButton).toBe(false);
    expect(result.settingsIntegration.returnToGeneralHasUpdate).toBe(true);
    expect(result.settingsIntegration.callsAfterNavigation).toEqual({ check: 0, download: 0, install: 0 });
    expect(result.appIntegration.focusedUpdate).toBe(true);
    expect(result.appIntegration.settingsStayedClosed).toBe(true);
    expect(result.appIntegration.reasonShown).toBe(true);
    expect(result.appIntegration.selectedSection).toBe("General");
    expect(result.appIntegration.heading).toBe("General");
    expect(result.appIntegration.updateVisible).toBe(true);
    expect(result.appIntegration.navHasUpdates).toBe(false);
    expect(result.appIntegration.calls).toEqual({ check: 0, download: 0, install: 0 });
    expect(result.appIntegration.errors).toEqual([]);
    expect(result.downloadPage).toEqual({
      hint: true, releaseKeyHint: false,
      buttons: ["Check for updates", "Download from agenc.ag"], downloadCalls: 1, openedMessage: true,
      indicatorLabel: "Update available. Open update menu",
    });
    expect(result.collapsedSidebar).toMatchObject({
      profileIndicatorShown: false, revealLabel: "Show the sidebar. Update available", badge: true,
      currentLabel: "Show the sidebar", currentBadge: false,
    });
    expect(result.collapsedSidebar.badgeWidth).toBeGreaterThan(5);
    process.stdout.write(`Update UI captures: ${result.captureDirectory}\n`);
  }, 25_000);
});
