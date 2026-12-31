import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const sidebar = readFileSync(
  new URL("../src/renderer/src/components/Sidebar.tsx", import.meta.url),
  "utf8",
);
const profileMenu = readFileSync(
  new URL(
    "../src/renderer/src/components/SidebarProfileMenu.tsx",
    import.meta.url,
  ),
  "utf8",
);
const projectMenu = readFileSync(
  new URL(
    "../src/renderer/src/components/ProjectMenu.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sessionMenu = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionMenu.tsx",
    import.meta.url,
  ),
  "utf8",
);
const sessionView = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const actionIcons = readFileSync(
  new URL(
    "../src/renderer/src/components/ActionIcons.tsx",
    import.meta.url,
  ),
  "utf8",
);
const app = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const rendererEntry = readFileSync(
  new URL("../src/renderer/index.tsx", import.meta.url),
  "utf8",
);
const daemon = readFileSync(
  new URL("../src/main/daemon.ts", import.meta.url),
  "utf8",
);
const settingsView = readFileSync(
  new URL(
    "../src/renderer/src/components/SettingsView.tsx",
    import.meta.url,
  ),
  "utf8",
);
const settingsNavIconSources = [
  "icon-ai-search.svg",
  "icon-image.svg",
  "icon-zsh.svg",
].map((filename) =>
  readFileSync(
    new URL(`../src/renderer/assets/${filename}`, import.meta.url),
    "utf8",
  ),
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const sidebarStyles = styles.slice(
  styles.indexOf("/* ── System sidebar navigation"),
);

function occurrences(source: string, value: string): number {
  return source.split(value).length - 1;
}

function declarationsFor(selector: string): string {
  const blocks = sidebarStyles.matchAll(/([^{}]+)\{([^{}]*)\}/g);
  for (const [, selectorList = "", declarations = ""] of blocks) {
    const selectors = selectorList
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (selectors.includes(selector)) return declarations;
  }
  throw new Error(`missing sidebar rule for ${selector}`);
}

function declarationsForAll(selector: string): string {
  return [...sidebarStyles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectorList = ""]) =>
      selectorList
        .split(",")
        .map((entry) => entry.trim())
        .includes(selector),
    )
    .map(([, , declarations = ""]) => declarations)
    .join("\n");
}

describe("system sidebar UI contract", () => {
  it("keeps the navigation app-specific and avoids the old CTA treatment", () => {
    expect(sidebar).toContain(
      '<aside className="sidebar app-sidebar" aria-label="AgenC navigation"',
    );
    expect(sidebar).toContain("inert={collapsed}");
    expect(sidebar).toMatch(
      /className="side-primary-item side-primary-new-session"[\s\S]*?onClick=\{onNewSession\}[\s\S]*?>[\s\S]*?<span>New session<\/span>/,
    );
    expect(sidebar).toMatch(
      /className=\{`side-primary-item \$\{pluginsActive \? "active" : ""\}`\}[\s\S]*?onClick=\{onOpenPlugins\}[\s\S]*?>[\s\S]*?<span>Plugins<\/span>/,
    );
    expect(sidebar).not.toMatch(/>\s*(?:Sites|Scheduled)\s*</);
    expect(sidebar).not.toMatch(
      /className=(?:"[^"]*\b(?:cta|btn-primary)\b[^"]*"|\{`[^`]*\b(?:cta|btn-primary)\b[^`]*`\})/,
    );
  });

  it("keeps Whisper controls in the composer and out of the sidebar", () => {
    expect(sidebar).not.toMatch(/WhisperPanel|whisper-preview-sidebar|onToggleWhisper|whisperPreparing/);
    expect(app).toContain("onToggleWhisper={toggleComposerWhisper}");
    expect(app).toContain('className={`icon-btn whisper-mode-toggle');
  });

  it("separates window chrome from the AgenC search and activity row", () => {
    const chromeIndex = sidebar.indexOf('className="side-window-chrome"');
    const headerIndex = sidebar.indexOf('className="side-header"');
    const header =
      sidebar.match(
        /<header className="side-header">([\s\S]*?)<\/header>/,
      )?.[1] ?? "";
    const actions =
      header.match(
        /<div className="side-header-actions">([\s\S]*?)<\/div>/,
      )?.[1] ?? "";

    expect(chromeIndex).toBeGreaterThan(-1);
    expect(chromeIndex).toBeLessThan(headerIndex);
    expect(sidebar).toContain("usesIntegratedWindowChrome");
    expect(sidebar).toMatch(
      /<div className="side-window-chrome">[\s\S]*?\{sidebarToggleButton\}[\s\S]*?<ChatNavigationControls/,
    );
    // The wordmark is gone from the rail, so the actions are the header's only
    // content. Assert its absence so it cannot come back unnoticed.
    expect(header).not.toContain('className="side-brand"');
    const actionsIndex = header.indexOf('className="side-header-actions"');
    expect(actionsIndex).toBeGreaterThan(-1);
    const searchIndex = actions.indexOf("Search sessions");
    const activityIndex = actions.indexOf("activity-button");
    expect(searchIndex).toBeGreaterThan(-1);
    expect(activityIndex).toBeGreaterThan(-1);
    expect(searchIndex).toBeLessThan(activityIndex);
    expect(occurrences(actions, "side-icon-button")).toBe(2);
    expect(actions).toContain("onOpenSearch();");
    expect(actions).toContain("searchActive ? \"active\" : \"\"");
    expect(actions).toContain("aria-pressed={searchActive}");
    expect(actions).toContain("activityOpen && !searchActive ? \"active\" : \"\"");
    expect(actions).toContain("aria-pressed={activityOpen && !searchActive}");
    expect(actions).toContain("aria-controls={ACTIVITY_PANEL_ID}");
    expect(actions).toContain("setActivityOpen((current) => !current)");
    expect(actions).not.toContain("disabled=");
    expect(actions).not.toContain("SidebarToggleIcon");
  });

  it("opens a real activity view in the sidebar, including its empty state", () => {
    expect(sidebar).toContain('const ACTIVITY_PANEL_ID = "sidebar-activity-panel";');
    expect(sidebar).toContain('className="sidebar-activity-view"');
    expect(sidebar).toContain('id={ACTIVITY_PANEL_ID}');
    expect(sidebar).toContain('aria-label="Activity"');
    expect(sidebar).not.toContain('className="sidebar-activity-head"');
    expect(sidebar).not.toContain("<h2>Activity</h2>");
    expect(sidebar).toContain("buildSidebarActivityGroups({");
    expect(sidebar).toContain("activityGroups.map((group, groupIndex)");
    expect(sidebar).toContain("group.entries.map(({ session, status })");
    expect(sidebar).toContain("<ActivityRow");
    expect(sidebar).toContain("setActivityOpen(false);");
    expect(sidebar).toContain("onSelectSession(session);");
    expect(sidebar).toContain("No new activity");
    expect(sidebar).toContain("Sessions waiting for you will appear here.");
    expect(sidebar).not.toContain("const attentionSession = sessions.find");
    expect(sidebar).toContain('if (event.key !== "Escape") return;');
    expect(sidebar).toContain(
      `document.querySelector('.profile-menu[role="menu"]') !== null`,
    );
    expect(sidebar).toContain("activityButtonRef.current?.focus()");
    expect(sidebar).toContain('status === "running"');
    expect(sidebar).toContain("{group.label}");
    expect(sidebar).toContain('group.priority ? " priority" : ""');
  });

  it("preserves the daemon's durable session activity timestamp", () => {
    expect(daemon).toContain("lastActiveAt: session.lastActiveAt");
  });

  it("styles chronological Activity headings as part of the sidebar rail", () => {
    const activityGroups = declarationsFor(
      ".app-sidebar .sidebar-activity-groups",
    );
    const activityHeading = declarationsFor(
      ".app-sidebar .sidebar-activity-group > h2",
    );
    expect(activityGroups).toMatch(/display:\s*flex/);
    expect(activityGroups).toMatch(/flex-direction:\s*column/);
    expect(activityHeading).toMatch(/font-size:\s*12px/);
    expect(activityHeading).toMatch(/font-weight:\s*620/);
    expect(activityHeading).toMatch(/color:\s*color-mix/);
  });

  it("centers the muted Activity empty state in the available rail", () => {
    const activityView = declarationsFor(
      ".app-sidebar .sidebar-activity-view",
    );
    const activityEmpty = declarationsFor(
      ".app-sidebar .sidebar-activity-empty",
    );
    const activityEmptyTitle = declarationsFor(
      ".app-sidebar .sidebar-activity-empty strong",
    );

    expect(activityView).toMatch(/display:\s*flex/);
    expect(activityView).toMatch(/flex-direction:\s*column/);
    expect(activityEmpty).toMatch(/flex:\s*1/);
    expect(activityEmpty).toMatch(/align-items:\s*center/);
    expect(activityEmpty).toMatch(/justify-content:\s*center/);
    expect(activityEmpty).toMatch(/text-align:\s*center/);
    expect(activityEmptyTitle).toMatch(
      /color:\s*color-mix\(in srgb, var\(--text\) 32%, var\(--text-secondary\)\)/,
    );
  });

  it("gives search and activity one shared icon frame and optical scale", () => {
    const iconFrame = declarationsFor(
      ".app-sidebar .side-header-actions .side-icon-button > svg",
    );
    expect(iconFrame).toMatch(/width:\s*18px/);
    expect(iconFrame).toMatch(/height:\s*18px/);
    expect(sidebar.match(/viewBox="0 0 18 18" width="18" height="18"/g)?.length)
      .toBeGreaterThanOrEqual(2);
    const selectedAction = declarationsFor(
      ".app-sidebar .side-icon-button.active",
    );
    expect(selectedAction).toMatch(
      /background:\s*color-mix\([\s\S]*?var\(--sidebar-action-selected\) 13%/,
    );
    expect(selectedAction).toMatch(
      /color:\s*var\(--sidebar-action-selected\)/,
    );
    expect(selectedAction).toMatch(/box-shadow:\s*inset 0 0 0 1px/);
    expect(styles).toMatch(
      /html\.theme-dark \.app-sidebar\s*\{[^}]*--sidebar-action-selected:\s*#91c2fa/s,
    );
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.app-sidebar \.sidebar-activity-marker\s*\{[\s\S]*?animation:\s*none/,
    );
  });

  it("has no phone button: phone and browser pairing went with the AgenC sign-in", () => {
    // Core's remote.* methods needed the AgenC account, so Desktop neither
    // polls for attached phones nor offers a way to pair one.
    expect(app).not.toContain("remoteStatus");
    expect(app).not.toContain("RemoteConnection");
    expect(sidebar).not.toContain("remoteDevicesConnected");
    expect(sidebar).not.toContain("onOpenRemoteConnection");
    expect(profileMenu).not.toMatch(/phone/i);
  });

  it("wires real workspace and plugin capabilities through App", () => {
    expect(sidebar).toContain(
      "readonly knownWorkspaces: readonly string[];",
    );
    expect(sidebar).toContain("readonly onOpenPlugins: () => void;");
    expect(sidebar).toContain(
      "buildSidebarModel({ sessions, sessionMeta, knownWorkspaces })",
    );
    expect(sidebar).toContain("onClick={onOpenPlugins}");
    expect(app).toContain("knownWorkspaces={sidebarWorkspaces}");
    expect(app).toContain("searchActive={searchOpen}");
    expect(app).toContain("onOpenPlugins={() => {");
    expect(app).toContain('setView("plugins");');
    expect(app).toContain('pluginsActive={view === "plugins"}');
    expect(app).toMatch(/<PluginsSurface\b[^>]*\/>/);
    expect(app).toContain(
      'useState<"main" | "plugins" | "routines" | "market" | "messages" | "settings">("main")',
    );
  });

  it("opens Plugins inside the persistent app shell and returns session actions to chat", () => {
    // The sidebar is memoized, so App hands it named, stable callbacks
    // rather than inline closures; the routing lives in those callbacks.
    expect(app).toContain("onOpenPlugins={openPluginsView}");
    const pluginRoute = app.match(
      /const openPluginsView = useCallback\(\(\) => \{([\s\S]*?)\n\s*\}, \[\]\);/,
    )?.[1];
    expect(pluginRoute).toContain('setView("plugins")');
    expect(pluginRoute).not.toContain("setSettingsSection");
    expect(app).toMatch(
      /view === "plugins"[\s\S]*?plugin-workspace-panel[\s\S]*?<PluginsSurface\b[^>]*\/>/,
    );
    expect(occurrences(app, "<PluginsSurface ")).toBe(1);
    expect(app).toContain("onSelectSession={selectSidebarSession}");
    expect(app).toMatch(
      /const selectSidebarSession = useCallback\(\(session: SessionInfo\) => \{[\s\S]*?setView\("main"\)[\s\S]*?visitSession/,
    );
    expect(app).toContain("onNewSession={newSidebarSession}");
    expect(app).toMatch(
      /const newSidebarSession = useCallback\(\(\) => \{[\s\S]*?setView\("main"\)[\s\S]*?startNewSession/,
    );
    expect(app).not.toContain("showOnboarding");
    expect(rendererEntry).toContain("<FirstRunFlow");
  });

  it("keeps Plugins exclusively in the primary sidebar instead of Settings", () => {
    expect(sidebar).toMatch(
      /onClick=\{onOpenPlugins\}[\s\S]*?<span>Plugins<\/span>/,
    );
    expect(app).toMatch(
      /view === "plugins"[\s\S]*?plugin-workspace-panel[\s\S]*?<PluginsSurface\b[^>]*\/>/,
    );
    expect(settingsView).not.toContain(
      'import { PluginsSurface } from "./plugins/PluginsSurface.js";',
    );
    expect(settingsView).not.toContain('{ id: "plugins", label: "Plugins"');
    expect(settingsView).not.toContain('section === "plugins"');
    expect(settingsView).not.toContain('<PluginsSurface />');
    expect(styles).not.toContain("settings-scroll-plugins");
  });

  it("keeps the Providers, Appearance, and Shortcuts icons dark in light mode", () => {
    for (const source of settingsNavIconSources) {
      expect(source).toContain('stroke="black"');
      expect(source).not.toContain("#99A0AE");
    }
  });

  it("moves support and settings into the account menu instead of standalone footer rows", () => {
    expect(sidebar).not.toContain('className="side-utilities"');
    expect(sidebar).not.toContain('aria-label="Support and settings"');
    expect(sidebar).toContain("<SidebarProfileMenu");

    expect(profileMenu).toContain(
      'const FEEDBACK_URL = "https://github.com/tetsuo-ai/agenc-desktop-source/issues";',
    );
    expect(profileMenu).toContain("href={FEEDBACK_URL}");
    expect(profileMenu).toContain('target="_blank"');
    expect(profileMenu).toContain('rel="noreferrer noopener"');
    expect(profileMenu).toMatch(/<span>\s*Feedback\s*<\/span>/);
    expect(profileMenu).toMatch(/<span>\s*Settings\s*<\/span>/);
    // There is no AgenC account to sign in to or out of.
    expect(profileMenu).not.toMatch(/Log out|Sign in|Signing in/);
  });

  it("does not repeat the name in the popup: the profile button already shows it", () => {
    expect(profileMenu).not.toContain("profile-menu-identity");
    expect(profileMenu).not.toContain("profile-menu-name");
    expect(profileMenu).not.toContain("profile-menu-chevron");
    expect(profileMenu).not.toContain("onOpenProfileSettings");
    expect(profileMenu).not.toContain("authenticated");
  });

  it("opens the Telegram agents dialog from the popup with the active project's folder", () => {
    expect(profileMenu).toMatch(/<span>\s*Telegram agents\s*<\/span>/);
    expect(profileMenu).toContain("<TelegramMark size={18} />");
    expect(profileMenu).toContain("onClick={openTelegramAgents}");
    expect(profileMenu).toMatch(/<TelegramAgentsDialog\s+projectCwd=\{projectCwd\}/);
    expect(sidebar).toContain("projectCwd={projectCwd}");
  });

  it("routes account and general settings independently without the old profile dialog", () => {
    expect(app).not.toContain(
      'from "./components/ProfileDialog.js"',
    );
    expect(app).not.toContain("<ProfileDialog");
    expect(app).not.toContain("profileOpen");

    const sidebarPropsStart = app.indexOf("<Sidebar");
    const sidebarPropsEnd = app.indexOf("/>", sidebarPropsStart);
    const sidebarProps = app.slice(sidebarPropsStart, sidebarPropsEnd);

    expect(sidebarProps).toContain("projectCwd={activeProjectCwd}");
    expect(app).toMatch(
      /const activeProjectCwd = state\.activeSessionId === null\s*\? selectedProjectCwd/,
    );
    expect(sidebarProps).toContain("onOpenSettings={openSidebarSettings}");
    expect(app).toMatch(
      /const openSidebarSettings = useCallback\(\(\) => \{[\s\S]*?setSettingsSection\("general"\)[\s\S]*?setView\("settings"\)/,
    );
    // The name from Settings > Profile stands where the account name was.
    expect(sidebarProps).toContain("personName={settings.personName}");
    const settingsPropsStart = app.indexOf("<SettingsView");
    const settingsPropsEnd = app.indexOf("/>", settingsPropsStart);
    for (const props of [sidebarProps, app.slice(settingsPropsStart, settingsPropsEnd)]) {
      expect(props).not.toMatch(/onLogin|onLogout|signingIn|authError/);
    }
    // No AgenC sign-in or sign-out is ever started from the app.
    expect(app).not.toMatch(/window\.agenc\.(login|logout)\(/);
    expect(app).not.toContain("useModelConnection");

    expect(profileMenu).toContain("onClick={() => run(onOpenSettings)}");
    expect(profileMenu).not.toMatch(/onLogin|onLogout/);
  });

  it("uses an accessible disclosure rather than a modal profile popup", () => {
    expect(profileMenu).toContain('aria-haspopup="menu"');
    expect(profileMenu).toContain("aria-expanded={open}");
    expect(profileMenu).toContain("aria-controls={PROFILE_MENU_ID}");
    expect(profileMenu).toContain("id={PROFILE_MENU_ID}");
    expect(profileMenu).toContain('role="menu"');
    expect(profileMenu.match(/^\s*role="menuitem"\s*$/gm)).toHaveLength(4);
    expect(profileMenu).not.toContain('role="separator"');
    expect(profileMenu).not.toContain('role="dialog"');
    expect(profileMenu).not.toContain('className="overlay"');
  });

  it("keeps the account trigger to one compact line with a font-height avatar", () => {
    expect(profileMenu).not.toContain("profile-sub");
    expect(profileMenu).toContain("profile-trigger-avatar");
    expect(profileMenu).toContain("profile-trigger-name");

    const card = declarationsFor(".app-sidebar .profile-trigger");
    const cardHeight = Number(card.match(/height:\s*(\d+)px/)?.[1]);
    expect(cardHeight, "account row needs an explicit compact height").toBeGreaterThan(0);
    expect(cardHeight).toBeLessThanOrEqual(40);
    expect(card).not.toMatch(/min-height:\s*58px/);

    const avatar = declarationsFor(".app-sidebar .profile-trigger-avatar");
    const avatarWidth = Number(avatar.match(/width:\s*(\d+)px/)?.[1]);
    const avatarHeight = Number(avatar.match(/height:\s*(\d+)px/)?.[1]);
    expect(avatarWidth).toBeGreaterThan(0);
    expect(avatarWidth).toBe(avatarHeight);
    expect(avatarHeight).toBeLessThanOrEqual(20);

    const name = declarationsFor(".app-sidebar .profile-trigger-name");
    const nameLineHeight = Number(name.match(/line-height:\s*(\d+)px/)?.[1]);
    expect(nameLineHeight).toBe(avatarHeight);
    expect(name).toMatch(/white-space:\s*nowrap/);
  });

  it("uses restrained account and primary-label weights in light mode", () => {
    const lightSelectors = [
      "html:not(.theme-dark) .app-sidebar .side-primary-new-session",
      "html:not(.theme-dark) .app-sidebar .profile-menu-name",
      "html:not(.theme-dark) .app-sidebar .profile-trigger-name",
    ];

    for (const selector of lightSelectors) {
      const declarations = declarationsFor(selector);
      const weight = Number(declarations.match(/font-weight:\s*(\d+)/)?.[1]);
      expect(declarations).toMatch(/color:\s*#303238/);
      expect(weight).toBeGreaterThanOrEqual(400);
      expect(weight).toBeLessThanOrEqual(480);
    }

    const activeItem = declarationsFor(
      "html:not(.theme-dark) .app-sidebar .side-primary-item.active",
    );
    expect(activeItem).toMatch(/color:\s*#303238/);
    expect(activeItem).toMatch(/font-weight:\s*500/);
  });

  it("exposes navigation and disclosure state to assistive technology", () => {
    expect(sidebar).toContain('aria-label="Main"');
    expect(sidebar).toContain('aria-label="Sessions"');
    expect(sidebar).toContain(
      'aria-current={active ? "page" : undefined}',
    );
    expect(sidebar).toContain(
      'aria-current={pluginsActive ? "page" : undefined}',
    );
    expect(sidebar).toContain("aria-expanded={open}");
    expect(sidebar).toContain("aria-controls={panelId}");
    expect(sidebar).toContain("aria-expanded={recentsOpen}");
    expect(sidebar).toContain('aria-controls="sidebar-recents-panel"');
    expect(sidebar).toContain("aria-hidden={!open}");
    expect(sidebar).toContain("aria-hidden={!recentsOpen}");
    expect(sidebar).toContain(
      "aria-label={`Session options for ${label}`}",
    );
    expect(sidebar).toContain('aria-expanded={menuOpen}');
    expect(sidebar).toContain(
      "aria-controls={menuOpen ? SESSION_MENU_ID : undefined}",
    );
    expect(sessionView).toContain("aria-expanded={sessionMenuOpen}");
    expect(sessionView).toContain(
      "sessionMenuOpen ? SESSION_MENU_ID : undefined",
    );
    expect(sidebar).toContain(
      "aria-label={`New session in ${project.name}`}",
    );
    expect(sidebar).toContain('aria-haspopup="menu"');
    expect(sidebar).toContain("aria-controls={");
    expect(projectMenu).toContain('role="menu"');
    expect(projectMenu).toContain('role="menuitem"');
    expect(projectMenu).toContain('role="menuitemcheckbox"');
  });

  it("keeps the kebab on sessions; project headers get a plus and a right-click menu", () => {
    // No overflow button on project headers: the only header action is the
    // plus (new session in that project); the options menu opens on
    // right-click so file-manager and copy-path stay reachable.
    expect(sidebar).not.toContain("project-menu-btn");
    expect(sidebar).not.toMatch(/>\s*\+\s*<\/button>/);
    expect(sidebar).toContain('className="project-add-btn"');
    expect(sidebar).toContain("onContextMenu={(event) => {");
    expect(sidebar).toContain("openProjectMenu(project, event.currentTarget);");
    expect(sidebar).toContain("<OverflowIcon />");
    // Pinning belongs to sessions; a pinned project has no meaning.
    expect(projectMenu).not.toMatch(/Pin project|Unpin project/);
    expect(projectMenu).not.toContain("<PinIcon />");
    expect(sidebar).not.toContain("project-pin-mark");
    expect(projectMenu).toContain("New session");
    expect(projectMenu).toContain("Show in file manager");
    expect(projectMenu).toContain("Copy path");
    expect(actionIcons).toContain("function OverflowIcon");
    expect(actionIcons).toContain("function PinIcon");
  });

  it("orients the overflow dots vertically", () => {
    const overflow = actionIcons.slice(
      actionIcons.indexOf("function OverflowIcon"),
      actionIcons.indexOf("function FolderIcon"),
    );
    // Three dots share one x and walk down the y axis.
    const circles = [...overflow.matchAll(/cx="([\d.]+)" cy="([\d.]+)"/g)];
    expect(circles).toHaveLength(3);
    expect(new Set(circles.map((match) => match[1])).size).toBe(1);
    expect(new Set(circles.map((match) => match[2])).size).toBe(3);

    const sidebarKebab = declarationsFor(
      ".app-sidebar .session-menu-btn > svg",
    );
    expect(sidebarKebab).toMatch(/width:\s*14px/);
    expect(sidebarKebab).toMatch(/height:\s*14px/);
    expect(sidebarKebab).toMatch(/position:\s*relative/);
    expect(sidebarKebab).toMatch(/z-index:\s*1/);

    const sessionRow = declarationsFor(".app-sidebar .session-item");
    const sessionMain = declarationsFor(".app-sidebar .session-item-main");
    const sessionMenu = declarationsFor(".app-sidebar .session-menu-btn");
    const menuBlur = declarationsFor(".app-sidebar .session-menu-btn::before");
    expect(sessionRow).toMatch(/position:\s*relative/);
    expect(sessionMain).toMatch(/width:\s*100%/);
    expect(sessionMain).toMatch(/flex:\s*none/);
    expect(sessionMenu).toMatch(/position:\s*absolute/);
    expect(sessionMenu).toMatch(/inset-inline-end:\s*14px/);
    expect(sessionMenu).toMatch(/width:\s*28px/);
    expect(menuBlur).toMatch(/inset:\s*3px 5px/);
    expect(menuBlur).toMatch(
      /background:\s*color-mix\(in srgb,\s*var\(--wrapper\)\s*82%,\s*transparent\)/,
    );
    expect(menuBlur).toMatch(/backdrop-filter:\s*blur\(10px\)/);
    expect(menuBlur).toMatch(/-webkit-backdrop-filter:\s*blur\(10px\)/);
  });

  it("keeps pin and unpin exclusively in the session three-dot menu", () => {
    expect(sessionMenu).toMatch(/Pin session|Unpin session/);
    expect(sessionMenu).toContain(
      "<PinIcon filled={meta?.pinned === true} />",
    );
    expect(sessionMenu).toMatch(/pinned:\s*meta\?\.pinned !== true/);
    expect(sessionMenu).toContain('role="menu"');
    expect(sessionMenu).toContain('role="menuitem"');
    expect(sessionMenu).toContain('role="menuitemcheckbox"');
    expect(sessionMenu).toContain(
      'aria-checked={meta?.pinned === true}',
    );
    expect(sessionMenu).toContain(
      '{meta?.pinned === true ? "Unpin session" : "Pin session"}',
    );

    const sessionRow = sidebar.slice(
      sidebar.indexOf("function SessionRow"),
      sidebar.indexOf("function ActivityRow"),
    );
    expect(sessionRow).not.toContain("session-pin-mark");
    expect(sessionRow).not.toContain("<PinIcon");
    expect(sessionRow).not.toContain("onUnpin");
    expect(sidebar).not.toContain("session-pin-mark");
    expect(sidebar).not.toContain("<PinIcon");
    expect(styles).not.toContain(".session-pin-mark");

    const pinIcon = actionIcons.slice(
      actionIcons.indexOf("function PinIcon"),
      actionIcons.indexOf("function PencilIcon"),
    );
    expect(pinIcon).toContain("filled = false");
    expect(pinIcon).toContain('fill="currentColor"');
    expect(pinIcon).toMatch(/filled\s*\?\s*"M9\.828\.722/);
    expect(pinIcon).toContain("M9.828.722");
    expect(pinIcon).not.toContain('stroke="currentColor"');
    expect(sidebar).toContain("const animation = node.animate(");
    expect(sidebar).toContain('transform: "translate(0, 0)"');
    expect(sidebar).toMatch(/duration:\s*(?:2[6-9]\d|300)/);
    expect(sidebar).toContain('easing: "cubic-bezier(0.23, 1, 0.32, 1)"');
    expect(sidebar).toContain(
      "if (reducedMotionRequested() || !shouldAnimate) return;",
    );
  });

  it("places live status before the title and reveals only overflowing titles on hover", () => {
    const sessionRowStart = sidebar.indexOf("function SessionRow");
    const activityRowStart = sidebar.indexOf("function ActivityRow");
    const sessionRow = sidebar.slice(sessionRowStart, activityRowStart);
    const statusIndex = sessionRow.indexOf("className={`session-status");
    const labelIndex = sessionRow.indexOf('<span className="label">{label}</span>');

    expect(statusIndex).toBeGreaterThan(-1);
    expect(labelIndex).toBeGreaterThan(statusIndex);
    expect(sessionRow).toContain("onMouseEnter={revealSessionTitle}");
    expect(sessionRow).toContain("onMouseLeave={resetSessionTitle}");
    expect(sessionRow).not.toContain("title={session.cwd ?? label}");
    expect(sidebar).toContain("label.scrollWidth - label.clientWidth");
    expect(sidebar).toContain("if (overflow <= 2) return;");
    expect(sidebar).toContain("overflow * 22");
    expect(sidebar).toContain("prefers-reduced-motion: reduce");
    expect(sidebar).toContain(
      'button.title = label.textContent?.trim() ?? ""',
    );
    expect(sidebar).toContain('removeAttribute("title")');

    const titleAtRest = declarationsFor(
      ".app-sidebar .session-item-main .label",
    );
    const titleWhileRevealing = declarationsFor(
      ".app-sidebar .session-item.title-revealing .session-item-main .label",
    );
    expect(titleAtRest).toMatch(/overflow:\s*hidden/);
    expect(titleAtRest).toMatch(/text-overflow:\s*ellipsis/);
    expect(titleAtRest).toMatch(/white-space:\s*nowrap/);
    expect(titleWhileRevealing).toMatch(/text-overflow:\s*clip/);
  });

  it("separates project identity from the adjacent session actions", () => {
    const headerStart = sessionView.indexOf('className="session-meta"');
    const headerEnd = sessionView.indexOf("<Transcript", headerStart);
    const header = sessionView.slice(headerStart, headerEnd);

    expect(header).toContain("<FolderIcon />");
    expect(header).toContain("{projectName}");
    expect(header).toContain("<OverflowIcon />");
    expect(header.indexOf("{projectName}")).toBeLessThan(
      header.indexOf("<OverflowIcon />"),
    );
    expect(header).toContain(
      'aria-haspopup={hasWorkspace ? "dialog" : undefined}',
    );
    expect(header).toContain("disabled={!hasWorkspace}");
    expect(header).toContain('role="dialog"');
    expect(header).toContain('aria-haspopup="menu"');
    expect(header).toContain("projectTaskCount");
    expect(header).toContain("projectActiveCount");
  });

  it("omits the entire Recents disclosure when no recent sessions exist", () => {
    expect(sidebar).toMatch(
      /\{model\.recents\.length > 0 && \([\s\S]*?className="sidebar-section recents-section"/,
    );
    expect(sidebar).not.toContain("No recent sessions");
  });

  it("uses one dedicated scroll region between fixed chrome", () => {
    expect(occurrences(sidebar, 'className="side-scroll"')).toBe(1);
    const scroll = declarationsFor(".app-sidebar .side-scroll");
    expect(scroll).toMatch(/flex:\s*1\b/);
    expect(scroll).toMatch(/min-height:\s*0\b/);
    expect(scroll).toMatch(/overflow-y:\s*auto\b/);
    expect(scroll).toMatch(/overflow-x:\s*hidden\b/);
    expect(scroll).toMatch(/padding:\s*11px 0 12px/);
  });

  it("keeps new sidebar primitives scoped away from other sidebar surfaces", () => {
    const scopedPrimitives = [
      "side-window-chrome",
      "side-header",
      "side-primary",
      "side-primary-item",
      "side-scroll",
      "project-row",
      "project-add-btn",
      "disclosure-panel",
      "session-item",
      "side-bottom",
      "profile-trigger",
    ];

    for (const primitive of scopedPrimitives) {
      expect(sidebarStyles).toMatch(
        new RegExp(`\\.app-sidebar\\s+\\.${primitive}\\b`),
      );
      expect(sidebarStyles).not.toMatch(
        new RegExp(`(?:^|\\n)\\s*\\.${primitive}\\b`, "m"),
      );
    }
  });

  it("uses compact primary rows and restrained active emphasis", () => {
    const primary = declarationsFor(".app-sidebar .side-primary-item");
    const height = primary.match(/height:\s*(\d+)px/)?.[1];
    expect(
      height,
      "primary navigation needs an explicit compact height",
    ).toBeDefined();
    expect(Number(height)).toBeLessThanOrEqual(40);

    const active = declarationsFor(".app-sidebar .session-item.active");
    const mix = active.match(
      /background:\s*color-mix\(in srgb,\s*var\(--text\)\s*(\d+)%,\s*transparent\)/,
    );
    expect(
      mix,
      "active session should use a token-based transparent mix",
    ).not.toBeNull();
    expect(Number(mix?.[1])).toBeLessThanOrEqual(10);
    expect(active).toMatch(/box-shadow:\s*none/);

    expect(declarationsFor(".app-sidebar .session-item")).toMatch(
      /border-radius:\s*var\(--radius-attached\)/,
    );
    expect(declarationsFor(".app-sidebar .session-item-main")).toMatch(
      /border-radius:\s*var\(--radius-attached\)/,
    );
    expect(declarationsFor(".app-sidebar .session-menu-btn")).toMatch(
      /border-radius:\s*var\(--radius-round\)/,
    );
  });

  it("indents session titles by the glyph column, not by a nested padding", () => {
    // Every row opens with a 6px status ring centered in an 8px slot; the slot
    // and its gap set titles in from the row edge without moving the text when
    // the mark becomes more compact. A nested list adds no padding of its own,
    // so the selected fill still spans the full row.
    const nestedList = declarationsFor(
      ".app-sidebar .sidebar-session-list.nested",
    );
    expect(nestedList).toMatch(/padding:\s*0 0 4px/);
    expect(nestedList).not.toMatch(/padding-left/);
    expect(sidebarStyles).not.toContain(
      ".app-sidebar .sidebar-session-list.nested .session-item-main",
    );
    const glyphSlot = declarationsFor(".app-sidebar .session-status");
    expect(glyphSlot).toMatch(/width:\s*6px/);
    expect(glyphSlot).toMatch(/height:\s*6px/);
    expect(glyphSlot).toMatch(/margin-inline:\s*1px/);
    expect(declarationsFor(".app-sidebar .session-glyph")).toMatch(
      /border:\s*1\.25px solid var\(--text-secondary\)/,
    );
    expect(declarationsFor(".app-sidebar .session-item-main")).toMatch(
      /gap:\s*10px/,
    );
    expect(declarationsFor(".app-sidebar .sidebar-show-more")).toMatch(
      /margin-left:\s*40px/,
    );
    expect(sidebar).toContain('<span className="session-glyph" aria-hidden="true" />');
  });

  it("reserves selected-row emphasis for sessions; project headers carry a chevron and a plus, never a fill", () => {
    const persistentFill =
      /background(?:-color)?:\s*(?!transparent\b|none\b)[^;]+;/;

    // The row class only gains "menu-open" while its right-click menu is up.
    expect(sidebar).toContain("`project-row${");
    expect(sidebar).not.toContain("contains-active");
    // The reference header reads "name ›" with a plus at the right; the
    // chevron turns down when the sessions are listed.
    expect(sidebar).toContain("<Chevron open={open} />");
    expect(sidebar).toContain('className="project-add-btn"');
    expect(sidebar).toContain("onNewSessionIn(project.cwd as string)");
    expect(sidebarStyles).not.toContain(".project-row.contains-active");
    expect(sidebarStyles).toContain(
      '.app-sidebar .project-toggle[aria-expanded="true"]',
    );
    expect(
      declarationsForAll(".app-sidebar .project-row:hover"),
    ).not.toMatch(persistentFill);
    expect(
      declarationsForAll(".app-sidebar .project-row:focus-within"),
    ).not.toMatch(persistentFill);
    expect(
      declarationsForAll(
        '.app-sidebar .project-toggle[aria-expanded="true"]',
      ),
    ).not.toMatch(persistentFill);
    expect(
      declarationsFor(".app-sidebar .session-item.active"),
    ).toMatch(persistentFill);
    const projectFocus = declarationsFor(
      ".app-sidebar .project-toggle:focus-visible",
    );
    expect(projectFocus).toMatch(/outline:\s*none/);
    expect(projectFocus).toMatch(/color:\s*var\(--text\)/);
    expect(
      declarationsFor(
        ".app-sidebar .project-toggle:focus-visible .project-name",
      ),
    ).toMatch(/text-decoration:\s*underline[\s\S]*text-decoration-thickness:\s*2px/);
  });

  it("shows only the project name inline while keeping the full path available on demand", () => {
    expect(sidebar).toContain('<span className="project-name">{project.name}</span>');
    expect(sidebar).not.toContain("project-hint");
    expect(sidebar).not.toContain("project.hint");
    expect(sidebar).not.toContain("project.showHint");
    expect(styles).not.toContain(".project-hint");
    expect(sidebar).toContain("title={project.cwd ?? project.name}");
    expect(projectMenu).toContain("window.agenc.clipboardWrite(cwd)");
    expect(projectMenu).toContain("Copy path");
  });

  it("keeps the project plus visible at rest and reveals session actions for keyboard focus", () => {
    const projectPlus = declarationsFor(".app-sidebar .project-add-btn");
    expect(projectPlus).toMatch(/opacity:\s*0\.7/);
    expect(projectPlus).not.toMatch(/visibility:\s*hidden/);

    const projectPlusHover = declarationsFor(
      ".app-sidebar .project-add-btn:hover",
    );
    expect(projectPlusHover).toMatch(/color:\s*var\(--text\)/);
    expect(projectPlusHover).toMatch(/background:\s*transparent/);

    const sessionReveal = declarationsFor(
      ".app-sidebar .session-item:focus-within .session-menu-btn",
    );
    expect(sessionReveal).toMatch(/visibility:\s*visible/);
    expect(sessionReveal).toMatch(/opacity:\s*1/);
  });

  it("animates disclosures and honors reduced-motion preferences", () => {
    const disclosure = declarationsFor(".app-sidebar .disclosure-panel");
    const openDisclosure = declarationsFor(
      ".app-sidebar .disclosure-panel.open",
    );
    expect(disclosure).toMatch(/grid-template-rows:\s*0fr/);
    expect(disclosure).toMatch(/transition:[\s\S]*grid-template-rows/);
    expect(openDisclosure).toMatch(/grid-template-rows:\s*1fr/);

    expect(sidebarStyles).toContain(
      "@media (prefers-reduced-motion: reduce)",
    );
    expect(sidebarStyles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.app-sidebar \.disclosure-panel,[\s\S]*?transition-duration:\s*1ms/,
    );
  });
});
