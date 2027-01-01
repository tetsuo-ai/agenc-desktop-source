import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { windowChromeOptions } from "../src/main/windowChrome.js";
import {
  MAC_TRAFFIC_LIGHT_POSITION,
  nativeTrafficLightCenter,
  rendererChromeCenter,
  usesRendererWindowControls,
  windowChromeCssMetrics,
} from "../src/shared/windowChromeGeometry.js";

const mainSource = readFileSync(
  new URL("../src/main/index.ts", import.meta.url),
  "utf8",
);
const ipcSource = readFileSync(
  new URL("../src/main/ipc.ts", import.meta.url),
  "utf8",
);
const preloadSource = readFileSync(
  new URL("../src/preload/index.ts", import.meta.url),
  "utf8",
);
const rendererSource = readFileSync(
  new URL("../src/renderer/index.tsx", import.meta.url),
  "utf8",
);
const appSource = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const settingsSource = readFileSync(
  new URL(
    "../src/renderer/src/components/SettingsView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sessionViewSource = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sidebarSource = readFileSync(
  new URL(
    "../src/renderer/src/components/Sidebar.tsx",
    import.meta.url,
  ),
  "utf8",
);
const firstRunSource = readFileSync(
  new URL(
    "../src/renderer/src/components/FirstRunFlow.tsx",
    import.meta.url,
  ),
  "utf8",
);
const browserPaneSource = readFileSync(
  new URL("../src/renderer/src/components/BrowserPane.tsx", import.meta.url),
  "utf8",
);
const terminalPaneSource = readFileSync(
  new URL("../src/renderer/src/components/TerminalPane.tsx", import.meta.url),
  "utf8",
);
const agentsPaneSource = readFileSync(
  new URL("../src/renderer/src/components/AgentsPane.tsx", import.meta.url),
  "utf8",
);
const browserPaneMainSource = readFileSync(
  new URL("../src/main/browserPane.ts", import.meta.url),
  "utf8",
);
const chatNavigationSource = readFileSync(
  new URL(
    "../src/renderer/src/components/ChatNavigationControls.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const settingsLogic = readFileSync(
  new URL("../src/renderer/src/settings.ts", import.meta.url),
  "utf8",
);
const devMockSource = readFileSync(
  new URL("../src/renderer/src/devMock.ts", import.meta.url),
  "utf8",
);

function integratedTopbarSource(): string {
  const start = appSource.indexOf("{usesIntegratedTopbar && (");
  const end = appSource.indexOf('{view === "plugins" ?', start);
  return start >= 0 && end > start ? appSource.slice(start, end) : "";
}

describe("desktop window chrome", () => {
  it("integrates native macOS traffic lights into the renderer titlebar", () => {
    expect(windowChromeOptions("darwin")).toMatchObject({
      titleBarStyle: "hiddenInset",
      trafficLightPosition: MAC_TRAFFIC_LIGHT_POSITION,
      vibrancy: "under-window",
      visualEffectState: "active",
      backgroundColor: "#00000000",
    });
    expect(mainSource).toContain('title: "AgenC"');
  });

  it("keeps the sidebar and main title strips at one compact height", () => {
    expect(styles).toMatch(/--window-chrome-height:\s*44px/);
    expect(styles).toMatch(/--window-chrome-padding-top:\s*8px/);
    expect(styles).toMatch(
      /\.app > \.main > \.main-column > \.topbar\s*\{[^}]*height:\s*var\(--window-chrome-height\)[^}]*padding-top:\s*var\(--window-chrome-padding-top\)/s,
    );
    expect(styles).toMatch(
      /\.app-sidebar \.side-window-chrome\s*\{[^}]*height:\s*var\(--window-chrome-height\)[^}]*padding:\s*var\(--window-chrome-padding-top\) 4px 0 8px/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.sidebar-reveal\s*\{[^}]*top:\s*calc\([^}]*var\(--window-chrome-height\) \+ var\(--window-chrome-padding-top\) - 28px[^}]*\/ 2[^}]*\)/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.settings-nav\s*\{[^}]*padding-top:\s*calc\(var\(--window-chrome-height\) \+ 40px\)/s,
    );
    expect(styles).toMatch(/\.topbar\s*\{[^}]*align-items:\s*center/s);
    expect(styles).toMatch(
      /\.app-sidebar \.side-window-chrome\s*\{[^}]*align-items:\s*center/s,
    );
  });

  it("keeps renderer controls centered on native traffic lights at every UI size", () => {
    for (const zoom of [12 / 14, 1, 18 / 14]) {
      const metrics = windowChromeCssMetrics(zoom);
      expect(metrics.height * zoom).toBeCloseTo(44, 8);
      expect(metrics.paddingTop * zoom).toBeCloseTo(8, 8);
      expect(rendererChromeCenter(zoom)).toBeCloseTo(
        nativeTrafficLightCenter(),
        8,
      );
    }

    expect(settingsLogic).toContain("windowChromeCssMetrics(uiZoom)");
    expect(settingsLogic).toContain('"--window-chrome-height"');
    expect(settingsLogic).toContain('"--window-chrome-padding-top"');
    expect(devMockSource).toContain(
      "document.documentElement.style.zoom = String(factor)",
    );
  });

  it("continues the chat surface through the main title strip", () => {
    expect(styles).toMatch(
      /\.app > \.main > \.main-column > \.topbar\s*\{[^}]*background:\s*var\(--chat-surface\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass\.theme-dark\s*\{[^}]*--chat-surface:\s*#101114/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass\.theme-dark \.panel\s*\{[^}]*background:\s*var\(--chat-surface\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\)\s*\{[^}]*--chat-surface:\s*#fbfbfc/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\) \.panel\s*\{[^}]*background:\s*var\(--chat-surface\)/s,
    );
  });

  it("keeps light glass navigation legible over macOS vibrancy", () => {
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\)\s*\{[^}]*--text-secondary:\s*rgba\(0, 0, 0, 0\.68\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\)\s*\{[^}]*--glass:\s*rgba\(251, 251, 252, 0\.78\)/s,
    );
    expect(styles).toMatch(
      /html\.theme-glass:not\(\.theme-dark\)\s*\{[^}]*--hairline:\s*rgba\(15, 20, 40, 0\.11\)/s,
    );
  });

  it("makes Linux and Windows frameless, Linux transparent, Windows opaque", () => {
    expect(windowChromeOptions("linux")).toMatchObject({
      frame: false,
      transparent: true,
      backgroundColor: "#00000000",
    });
    expect(windowChromeOptions("win32")).toEqual({
      frame: false,
      backgroundColor: "#000000",
    });
    for (const platform of ["linux", "win32"] as const) {
      expect(windowChromeOptions(platform)).not.toHaveProperty("titleBarStyle");
      expect(windowChromeOptions(platform)).not.toHaveProperty("titleBarOverlay");
    }
    expect(windowChromeOptions("win32")).not.toHaveProperty("transparent");
    // No native caption remains to recolor: the renderer owns the controls.
    expect(mainSource).not.toContain("setTitleBarOverlay");
    expect(styles).not.toContain("titlebar-area");
  });

  it("draws renderer window controls on every frameless platform only", () => {
    expect(usesRendererWindowControls("linux")).toBe(true);
    expect(usesRendererWindowControls("win32")).toBe(true);
    expect(usesRendererWindowControls("darwin")).toBe(false);
    for (const source of [settingsSource, firstRunSource]) {
      expect(source).toContain(
        "usesRendererWindowControls(window.agenc.platform) && <WindowControls />",
      );
    }
    // The main shell hands the controls to the pane column while one is open.
    expect(appSource).toContain(
      "usesRendererWindowControls(window.agenc.platform) && !paneHeaderHostsWindowControls && <WindowControls />",
    );
    for (const source of [appSource, settingsSource, firstRunSource]) {
      expect(source).not.toContain('platform === "linux" && <WindowControls />');
    }
    expect(settingsSource).toContain('window.agenc.platform === "darwin"');
  });

  it("gives the Windows topbar the same drag regions and spacing as Linux", () => {
    for (const platform of ["linux", "win32"]) {
      expect(styles).toMatch(
        new RegExp(`html\\.platform-${platform} \\.topbar[^{]*\\{[^}]*-webkit-app-region:\\s*drag`, "s"),
      );
      expect(styles).toMatch(
        new RegExp(`html\\.platform-${platform} \\.topbar button,[^{]*\\{[^}]*-webkit-app-region:\\s*no-drag`, "s"),
      );
      expect(styles).toMatch(
        new RegExp(`html\\.platform-${platform} \\.topbar-pane-tools[^{]*\\{[^}]*margin-right:\\s*8px`, "s"),
      );
      expect(styles).toMatch(
        new RegExp(`html\\.platform-${platform} \\.app-sidebar \\.side-window-chrome[^{]*\\{[^}]*-webkit-app-region:\\s*drag`, "s"),
      );
      expect(styles).toMatch(
        new RegExp(`html\\.platform-${platform} \\.first-run-glass[^{]*\\{[^}]*inset:\\s*var\\(--window-chrome-height\\) 13px 13px`, "s"),
      );
    }
    expect(styles).toMatch(
      /html\.platform-mac,\s*html\.platform-linux,\s*html\.platform-win32\s*\{[^}]*--tools-clear:\s*40px/s,
    );
    // Only the transparent Linux shell draws its own radius and shadow.
    expect(styles).not.toMatch(/html\.platform-win32 \.app\s*\{/);
    expect(styles).not.toMatch(/html\.platform-win32,?\s*[^{]*body\s*\{[^}]*background:\s*transparent/s);
  });

  it("provides drag and no-drag regions for every macOS shell state", () => {
    expect(styles).toContain(
      "html.platform-mac .app-sidebar .side-window-chrome",
    );
    expect(styles).toContain("html.platform-mac .topbar");
    expect(styles).toContain("html.platform-mac .settings-nav");
    expect(styles).toContain("html.platform-mac .sidebar-reveal");
    expect(styles).toContain(
      "html.platform-mac .app-sidebar .side-window-chrome button",
    );
    expect(styles).toMatch(/-webkit-app-region:\s*drag/);
    expect(styles).toMatch(/-webkit-app-region:\s*no-drag/);
    expect(styles).toMatch(
      /html\.platform-mac \.app-sidebar \.side-window-chrome\s*\{[^}]*padding-left:\s*76px/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.app-sidebar \.side-header\s*\{[^}]*-webkit-app-region:\s*no-drag/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.sidebar-reveal\s*\{[^}]*left:\s*88px/s,
    );
  });

  it("keeps native macOS glass visible while tinting it with the selected palette", () => {
    const genericDarkGlass = styles.lastIndexOf(
      "html.theme-glass.theme-dark body",
    );
    const macGlass = styles.lastIndexOf(
      "html.platform-mac.theme-glass body",
    );

    expect(genericDarkGlass).toBeGreaterThan(-1);
    expect(macGlass).toBeGreaterThan(genericDarkGlass);
    const macGlassRule = styles.slice(
      macGlass,
      styles.indexOf("}", macGlass) + 1,
    );

    expect(macGlassRule).toMatch(/background-color:\s*transparent/);
    expect(macGlassRule).toMatch(/background-image:/);
    for (const variable of ["--aur1", "--aur2", "--aur3", "--aur4"]) {
      expect(macGlassRule).toContain(`var(${variable})`);
    }
    expect(macGlassRule).not.toContain("var(--aur-base)");
  });

  it("nests the collapsed sidebar control inside the draggable title strip", () => {
    const topbarBody = integratedTopbarSource();

    expect(topbarBody).toMatch(
      /showShellSidebarReveal[\s\S]*?<SidebarReveal[\s\S]*?className="sidebar-reveal"[\s\S]*?onClick=\{toggleSidebar\}/,
    );
    expect(appSource).toContain(
      "showShellSidebarReveal && !usesIntegratedTopbar",
    );
    // Whenever the rail is collapsed, not only when the stored preference
    // says so. The first-run choice collapses it itself, and the reveal has
    // to be there or that screen has no way to open the sidebar at all.
    expect(appSource).toContain(
      "const showShellSidebarReveal = railCollapsed;",
    );
    expect(sessionViewSource).not.toContain("SidebarReveal");
    expect(styles).toMatch(
      /html\.platform-mac \.topbar \.sidebar-reveal\s*\{[^}]*-webkit-app-region:\s*no-drag[^}]*pointer-events:\s*auto/s,
    );
  });

  it("places accessible chat history controls beside the sidebar toggle", () => {
    const integratedChrome = integratedTopbarSource();

    expect(sidebarSource).toMatch(
      /className="side-window-chrome"[\s\S]*?\{sidebarToggleButton\}[\s\S]*?<ChatNavigationControls/,
    );
    expect(sidebarSource).toMatch(
      /!usesIntegratedWindowChrome && showWindowNavigation[\s\S]*?<ChatNavigationControls/,
    );
    expect(appSource).toContain('const railCollapsed = view === "messages" ? messagesRailHidden :');
    expect(appSource).toContain('showWindowNavigation={view === "messages" ? !railCollapsed : !sidebarHidden}');
    expect(integratedChrome).toMatch(
      /<SidebarReveal[\s\S]*?<ChatNavigationControls[\s\S]*?className="topbar-chat-navigation"/,
    );
    expect(chatNavigationSource).toContain('role="group"');
    expect(chatNavigationSource).toContain('aria-label="Chat navigation"');
    expect(chatNavigationSource).toContain('aria-label="Go back"');
    expect(chatNavigationSource).toContain('aria-label="Go forward"');
    expect(chatNavigationSource).toContain("disabled={!canGoBack}");
    expect(chatNavigationSource).toContain("disabled={!canGoForward}");
    expect(chatNavigationSource).toContain('aria-hidden="true"');
    expect(styles).toMatch(
      /\.chat-navigation-button:hover:not\(:disabled\)\s*\{[^}]*color:\s*var\(--text\)/s,
    );
    expect(styles).toMatch(
      /\.chat-navigation-button:disabled\s*\{[^}]*cursor:\s*default[^}]*opacity:\s*0\.34/s,
    );
    expect(styles).toMatch(
      /html\.theme-dark \.chat-navigation-button:focus-visible\s*\{[^}]*outline-color:/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.topbar-chat-navigation\s*\{[^}]*left:\s*120px/s,
    );
    expect(styles).toMatch(
      /\.sidebar-reveal\s*\{[^}]*top:\s*calc\([^}]*var\(--window-chrome-height\) \+ var\(--window-chrome-padding-top\) - 28px[^}]*\/ 2[^}]*\)/s,
    );
  });

  it("hosts the active session header in the same topbar row as shell controls", () => {
    const integratedChrome = integratedTopbarSource();
    const revealIndex = integratedChrome.indexOf("showShellSidebarReveal");
    const sessionSlotIndex = integratedChrome.indexOf(
      'className="topbar-session-slot"',
    );
    const paneToolsIndex = integratedChrome.indexOf("paneToggleButtons");

    expect(integratedChrome).not.toBe("");
    expect(integratedChrome).toMatch(
      /className=\{`topbar\$\{showsSessionHeader \? " session-topbar" : ""\}`\}/,
    );
    expect(revealIndex).toBeGreaterThan(-1);
    expect(sessionSlotIndex).toBeGreaterThan(revealIndex);
    expect(paneToolsIndex).toBeGreaterThan(sessionSlotIndex);
    expect(sessionViewSource).toContain(
      "readonly headerHost?: HTMLElement | null;",
    );
    expect(appSource).toContain(
      "headerHost={usesIntegratedTopbar ? sessionHeaderHost : undefined}",
    );
    expect(sessionViewSource).toContain(
      "headerHost === undefined\n        ? sessionHeader",
    );
    expect(sessionViewSource).toContain(
      "createPortal(sessionHeader, headerHost)",
    );

    expect(styles).toMatch(
      /\.topbar\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center/s,
    );
    expect(styles).toMatch(
      /\.topbar-session-slot\s*\{[^}]*flex:\s*1 1 auto[^}]*min-width:\s*0[^}]*height:\s*100%[^}]*display:\s*flex[^}]*align-items:\s*center/s,
    );
    expect(styles).toMatch(
      /\.topbar-session-slot \.session-meta\s*\{[^}]*height:\s*100%[^}]*margin:\s*0[^}]*padding:\s*0[^}]*border:\s*0/s,
    );
    expect(styles).toContain("html.platform-mac .topbar button");
  });

  it("tracks native fullscreen instead of inferring it from viewport width", () => {
    expect(ipcSource).toContain('"agenc:windowFullscreen"');
    expect(ipcSource).toMatch(/win\?\.isFullScreen\(\)/);
    expect(mainSource).toContain('"enter-full-screen"');
    expect(mainSource).toContain('"leave-full-screen"');
    expect(mainSource).toContain('"agenc:windowFullscreenChanged"');
    expect(preloadSource).toContain("windowFullscreen: (): Promise<boolean>");
    expect(preloadSource).toContain(
      'ipcRenderer.invoke("agenc:windowFullscreen")',
    );
    expect(preloadSource).toContain("onWindowFullscreen:");
    expect(preloadSource).toContain(
      'ipcRenderer.on("agenc:windowFullscreenChanged", handler)',
    );
    expect(rendererSource).toContain("window.agenc.windowFullscreen()");
    expect(rendererSource).toContain("window.agenc.onWindowFullscreen");
    expect(rendererSource).toContain(
      'document.documentElement.classList.toggle("window-fullscreen"',
    );
  });

  it("only reclaims the macOS traffic-light inset in native fullscreen", () => {
    // A merely wide or maximized window still owns visible traffic lights,
    // so its normal inset must not be hidden behind a viewport breakpoint.
    expect(styles).toMatch(
      /html\.platform-mac \.app-sidebar \.side-window-chrome\s*\{[^}]*padding-left:\s*76px/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac \.sidebar-reveal\s*\{[^}]*left:\s*88px/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac\.window-fullscreen \.app-sidebar \.side-window-chrome\s*\{[^}]*padding-left:\s*8px/s,
    );
    expect(styles).toMatch(
      /html\.platform-mac\.window-fullscreen \.sidebar-reveal\s*\{[^}]*left:\s*8px/s,
    );
  });

  it("lets an open pane column reach the window top and host the shell controls", () => {
    // Chat column and pane column are siblings; the pane column is not under the topbar.
    expect(appSource).toMatch(/<main className="main">\s*<div className="main-column">/);
    const mainColumnEnd = appSource.indexOf("</div>\n        {view !== \"plugins\" && view !== \"routines\" && view !== \"market\" && view !== \"messages\" && sideMounted && (");
    expect(mainColumnEnd).toBeGreaterThan(appSource.indexOf('<div className="main-column">'));
    expect(appSource).toContain('const paneHeaderHostsWindowControls = view === "main" && sideOpen;');
    // The pane toggles stay in the chat topbar beside the column; only window controls move.
    expect(appSource).not.toContain("leading={");
    for (const pane of ["<BrowserPane\n", "<TerminalPane\n", "<AgentsPane\n"]) {
      const start = appSource.indexOf(pane);
      expect(start).toBeGreaterThan(0);
      const props = appSource.slice(start, start + 600);
      expect(props).toContain("windowStrip={index === 0}");
      expect(props).toContain("trailing={index === 0 && paneHeaderHostsWindowControls && usesRendererWindowControls(window.agenc.platform) ? <WindowControls /> : null}");
    }
    for (const source of [browserPaneSource, terminalPaneSource, agentsPaneSource]) {
      expect(source).toContain("readonly windowStrip?: boolean;");
      expect(source).toContain("{trailing}");
      expect(source).not.toContain("leading");
    }
    expect(browserPaneSource).toContain('className={`browser-tabs${windowStrip ? " pane-window-strip" : ""}`}');
    expect(terminalPaneSource).toContain('className={`terminal-bar${windowStrip ? " pane-window-strip" : ""}`}');
    expect(agentsPaneSource).toContain('className={`agents-pane-head${windowStrip ? " pane-window-strip" : ""}`}');
    // The strip has the chrome row's geometry and drag behaviour; its controls stay clickable.
    expect(styles).toMatch(/\.pane-window-strip\s*\{[^}]*height:\s*var\(--window-chrome-height\)[^}]*padding-top:\s*var\(--window-chrome-padding-top\)[^}]*-webkit-app-region:\s*drag/s);
    expect(styles).toMatch(/\.pane-window-strip button,[\s\S]*?\.pane-window-strip \.win-controls\s*\{[^}]*-webkit-app-region:\s*no-drag/s);
    expect(styles).toMatch(/\.main\s*\{[^}]*flex-direction:\s*row/s);
    expect(styles).toMatch(/\.side-stack\.shown\s*\{[^}]*padding:\s*0 10px 10px/s);
    // The page and the terminal screen are the rounded surfaces; the native page view matches.
    expect(styles).toMatch(/\.browser-frame\s*\{[^}]*border-radius:\s*var\(--radius-surface\)/s);
    expect(styles).toMatch(/\.terminal-screen\s*\{[^}]*border-radius:\s*var\(--radius-surface\)/s);
    expect(browserPaneMainSource).toContain("const BROWSER_VIEW_CORNER_RADIUS = 12;");
    expect(browserPaneMainSource).toContain("view.setBorderRadius(BROWSER_VIEW_CORNER_RADIUS)");
  });

  it("places terminal and browser toggles in the interactive main bar", () => {
    const paneToggleBody =
      appSource.match(
        /const paneToggleButtons = \([\s\S]*?<div className="topbar-pane-tools"[\s\S]*?>([\s\S]*?)<\/div>\s*\);/,
      )?.[1] ?? "";
    const topbarBody = integratedTopbarSource();
    const panelToolsBody =
      appSource.match(
        /<div className="panel-tools">([\s\S]*?)<\/div>/,
      )?.[1] ?? "";

    expect(paneToggleBody).toContain("setTerminalOpen(next)");
    expect(paneToggleBody).toContain('window.agenc.browserShow(next, "toolbar")');
    expect(paneToggleBody).toContain('aria-label={terminalOpen ? "Close the terminal"');
    expect(paneToggleBody).toContain("aria-pressed={browserState.visible}");
    expect(topbarBody).toContain(
      'view === "main" && paneToggleButtons',
    );
    expect(appSource).toMatch(
      /\{!usesIntegratedTopbar && \([\s\S]*?<div className="panel-tools">/,
    );
    expect(panelToolsBody).toContain("{paneToggleButtons}");
    expect(styles).toMatch(
      /html\.platform-mac \.topbar-pane-tools\s*\{[^}]*-webkit-app-region:\s*no-drag/s,
    );
  });
});
