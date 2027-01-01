import { readFileSync } from "node:fs";

import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniElement, MiniEvent } from "./helpers/mini-dom.js";

const onboarding = readFileSync(
  new URL("../src/renderer/src/components/Onboarding.tsx", import.meta.url),
  "utf8",
);
const firstRun = readFileSync(
  new URL("../src/renderer/src/components/FirstRunFlow.tsx", import.meta.url),
  "utf8",
);
const rendererEntry = readFileSync(
  new URL("../src/renderer/index.tsx", import.meta.url),
  "utf8",
);
const app = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const mainEntry = readFileSync(
  new URL("../src/main/index.ts", import.meta.url),
  "utf8",
);
const daemon = readFileSync(
  new URL("../src/main/daemon.ts", import.meta.url),
  "utf8",
);
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");

describe("welcome screen", () => {
  it("shows the same keychain help as Settings in Choose a model and clears it on success", async () => {
    const dom = installMiniDom();
    vi.stubGlobal("HTMLElement", MiniElement);
    const create = dom.document.createElement.bind(dom.document);
    dom.document.createElement = tag => tag === "dialog"
      ? Object.assign(create(tag), { showModal() {}, close() {} }) : create(tag);
    const reason = "signed in, but storing tokens failed: agenc-keychain-helper: Keychain add failed (OSStatus -25307: A default keychain could not be found.)";
    dom.window.agenc = {
      platform: "darwin",
      onGrokOauthProgress: () => () => {},
      grokOauthStatus: async () => false,
      grokOauthLogin: vi.fn().mockRejectedValueOnce(new Error(reason)).mockResolvedValue("account"),
      setProviderAuthMode: async () => {},
      providerStatus: async () => [],
      configGet: async () => "",
      providerKeys: async () => [],
    };
    const { createRoot } = await import("react-dom/client");
    const { ModelChoice } = await import("../src/renderer/src/components/ModelChoice.js");
    const { settingsCache } = await import("../src/renderer/src/settingsData.js");
    const root = createRoot(document.createElement("div"));
    const onPick = vi.fn();
    const signIn = () => act(async () => {
      dom.document.querySelectorAll("button").find(button => button.textContent.includes("Sign in with X"))!
        .dispatchEvent(new MiniEvent("click"));
    });
    const alert = () => dom.document.querySelector('[role="alert"]');
    try {
      await act(async () => root.render(createElement(ModelChoice, {
        agents: [], agentsLoading: false, localModels: null, onRefreshLocal: vi.fn(), status: [],
        connectedModels: [], onPick, onCloudModel: async () => "grok", onClose: vi.fn(),
        routine: false, session: false, needsModel: false, welcome: true,
      })));
      // Everybody passes this page once. Our Terms stand beside the way out of it.
      const link = dom.document.querySelector(".model-choice-actions")!.querySelector("a")!;
      expect([link.parentNode!.textContent, link.getAttribute("href")]).toEqual(["By continuing you agree to the Terms.", "https://agenc.ag/terms"]);
      await signIn(); // Open the X page.
      await signIn();
      expect(alert()?.textContent).toBe("X accepted your sign-in, but your Mac could not save it. Unlock or set up your default keychain in Keychain Access.");
      expect(alert()?.textContent).toBe(settingsCache.grokError);
      expect(onPick).not.toHaveBeenCalled();
      await signIn();
      expect(onPick).toHaveBeenCalledOnce();
      expect(alert()).toBeNull();
      expect(settingsCache.grokError).toBeNull();
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it("keeps the normal no-session hero free of login and suggestion cards", () => {
    expect(onboarding).toContain("<AgencLogo");
    expect(onboarding).not.toContain("Sign in with Grok");
    expect(onboarding).not.toContain("GrokSignIn");
    expect(onboarding).not.toContain("suggest-grid");
    expect(onboarding).not.toContain("Not sure where to start?");
    expect(onboarding).not.toContain("Build & debug");
    expect(styles).not.toMatch(/\.suggest-(?:grid|card|text|title|desc)/);
  });

  it("renders the empty state with only its optional slot", () => {
    // The welcome screen still owns its own content. The one prop it takes is
    // a slot for the first-load model choices, which App fills only on the
    // first load after setup; it never regained per-action callbacks.
    expect(app).toContain("<EmptyState");
    expect(app).toContain("below={");
    expect(app).not.toContain("<EmptyState onNewSession=");
  });

  it("gates the real app behind durable first-run state", () => {
    expect(rendererEntry).toContain("window.agenc.firstRunState()");
    expect(rendererEntry).toContain("<FirstRunFlow");
    // App is handed one thing: whether setup finished in THIS launch. It has
    // no other way to know, and the model choices must greet a first load
    // rather than every returning user.
    expect(rendererEntry).toContain("<App justOnboarded={justOnboarded} />");
    expect(rendererEntry).toContain("setJustOnboarded(true)");
  });

  it("implements the approved Welcome, Preparing and minimal Ready sequence", () => {
    expect(firstRun).toContain("Welcome to AgenC");
    expect(firstRun).toContain("preparing agenc");
    expect(firstRun).toContain("AgenC Ready");
    expect(firstRun).not.toContain("first-run-ready-shell");
    expect(firstRun).not.toContain("Choose workspace");
    expect(firstRun).not.toContain("first-run-ready-logo");
    expect(firstRun).toContain("readiness.phase === \"ready\"");
    expect(firstRun).toContain(".runtimeReadiness()");
    expect(firstRun).not.toContain("Sign in");
    expect(firstRun).toContain("firstRunProgressStageIndex");
    expect(firstRun).toContain("FIRST_RUN_PROGRESS_STEP_MS");
    expect(firstRun).toContain("FIRST_RUN_PROGRESS_SETTLE_MS");
    expect(firstRun).toContain("progressReadySettled");
    expect(firstRun).toContain("aria-valuemin={0}");
    expect(firstRun).toContain("aria-valuemax={100}");
    expect(firstRun).toContain("aria-valuenow={progress.percent}");
    expect(firstRun).toContain("aria-valuetext={progress.valueText}");
    expect(firstRun).toContain('aria-atomic="true"');
    expect(firstRun).not.toContain("Getting everything ready");
    expect(firstRun).not.toContain("Starting AgenC");
    expect(firstRun).not.toMatch(/>\s*(?:Retry|Finish setup)\s*</);
    // Setup remains automatic; its actions are recovery only, never a
    // mandatory Continue/Finish step: try again or open anyway when Core
    // cannot start or has not answered after a minute.
    expect(firstRun.match(/<button\b/g)).toHaveLength(2);
    expect(firstRun).toContain("{wayOut !== null && caption.current === wayOut.line && onOpenAnyway !== undefined && ");
    expect(firstRun).toContain(">try again</button>");
    expect(firstRun).toContain(">open anyway</button>");
    // Setup waits for Core only: no speech model check, download or retry.
    expect(firstRun).not.toMatch(/whisper|speech/iu);
    // One plain line under the bar (product decision, 2026-11-22): Core's reason goes to
    // the app log, never to this screen.
    expect(firstRun).not.toContain("first-run-problem-detail");
    expect(firstRun).not.toContain("first-run-problem-hint");
    expect(firstRun).not.toMatch(/\{\s*(?:readiness\.detail|wayOut\.problem|problem)\s*\}/u);
    expect(firstRun).toContain('"setup paused. let\'s try that again."');
    expect(firstRun).not.toContain('>retry setup</button>');
    // firstRunProgressView owns the captions.
    expect(firstRun).not.toContain('"setting up the essentials"');
    expect(firstRun).toContain("firstRunProgressView(");
    expect(firstRun).toContain("FIRST_RUN_COMPLETION_RETRY_BASE_MS");
    expect(firstRun).toContain("firstRunCompletionRetryDelay");
    expect(styles).not.toContain(".first-run-retry");
    expect(firstRun).toContain('role="status"');
    expect(firstRun).toContain('<span className="visually-hidden">AgenC Ready</span>');
    expect(firstRun).not.toContain("readiness.detail ??");
    expect(firstRun).toContain("first-run-handwriting-stroke");
    expect(firstRun).toContain("WELCOME_HANDWRITING");
    expect(firstRun).toContain("READY_HANDWRITING");
    expect(firstRun).not.toContain("first-run-writing-reveal");
    expect(firstRun).not.toContain('<i aria-hidden="true" />');
    expect(styles).toContain("@media (prefers-reduced-motion: reduce)");
    expect(styles).toContain("first-run-handwriting-trace");
    // The caption now fades out as well as in: `first-run-status-change` was
    // enter-only, and React's key swap unmounted the old text before it could
    // leave. The bar lost its CSS easing because a frame loop advances it at
    // a constant rate; a transition here would put the visible steps back.
    expect(styles).toContain("first-run-status-in");
    expect(styles).toContain("first-run-status-out");
    expect(styles).not.toContain("first-run-status-change");
    expect(styles).not.toContain("transition: transform 420ms");
    expect(styles).not.toContain("first-run-progress-fill");
    expect(styles).toMatch(
      /html\.platform-mac \.first-run-stage::before\s*\{[^}]*height:\s*var\(--window-chrome-height\)/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.first-run-glass\s*\{[^}]*inset:\s*var\(--window-chrome-height\) 13px 13px/s,
    );
    expect(styles).not.toContain("first-run-writing-caret");
    expect(styles).not.toContain("first-run-ready-caret");
  });

  it("finishes setup on Core's readiness alone, with no speech engine or model in the way", () => {
    // A Mac with no whisper.cpp and no speech model must reach "you're all
    // set": nothing speech-related runs or can surface during first run.
    const complete = withoutComments(mainEntry.slice(
      mainEntry.indexOf('ipcMain.handle("agenc:completeFirstRun"'),
      mainEntry.indexOf('ipcMain.handle("agenc:openAnywayFirstRun"'),
    ));
    expect(complete).toContain("bridge.captureRuntimeReadiness()");
    expect(complete).toContain("getFirstRunStore().complete()");
    expect(complete).not.toMatch(/whisper|speech|model/iu);
    const hydrate = withoutComments(daemon.slice(
      daemon.indexOf("async #hydrateRuntimeOnce("),
      daemon.indexOf("async refresh(): Promise<boolean>"),
    ));
    expect(hydrate).not.toMatch(/whisper|speech/iu);
    expect(withoutComments(firstRun)).not.toMatch(/whisper|speech/iu);
  });

  it("logs Core's reason for a stopped setup and keeps it off the screen", () => {
    const readiness = daemon.slice(
      daemon.indexOf("#setRuntimeReadiness(readiness: RuntimeReadiness): void {"),
      daemon.indexOf("#markRuntimeInventory("),
    );
    expect(readiness).toContain("runtimeReadinessProblem(readiness)");
    expect(readiness).toContain("problem=${JSON.stringify(redactForLog(problem))}");
  });
});
