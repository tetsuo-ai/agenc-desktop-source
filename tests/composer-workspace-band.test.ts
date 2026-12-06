import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { configuredProjectCwd } from "../src/renderer/src/settings.js";

const composerSource = readFileSync(
  new URL("../src/renderer/src/components/Composer.tsx", import.meta.url),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);
const appSource = readFileSync(
  new URL("../src/renderer/src/App.tsx", import.meta.url),
  "utf8",
);
const settingsSource = readFileSync(
  new URL("../src/renderer/src/settings.ts", import.meta.url),
  "utf8",
);
const ipcSource = readFileSync(
  new URL("../src/main/ipc.ts", import.meta.url),
  "utf8",
);

describe("composer workspace band", () => {
  it("renders the project picker as an accessible keyboard menu", () => {
    expect(composerSource).toContain('aria-expanded={open}');
    expect(composerSource).toContain('aria-haspopup="dialog"');
    expect(composerSource).toContain('aria-controls={open ? listId : undefined}');
    expect(composerSource).toContain('aria-label="Choose workspace"');
    expect(composerSource).toContain('aria-label="Search projects"');
    expect(composerSource).toContain('onKeyDown={onMenuKeyDown}');
    expect(composerSource).toContain('closeMenu(true)');
  });

  it("uses a wide surface behind the composer instead of a corner pill", () => {
    expect(styles).toMatch(
      /\.composer-ws-wrap\s*\{[^}]*bottom:\s*100%[^}]*left:\s*20px[^}]*right:\s*20px/s,
    );
    expect(styles).toMatch(
      /\.composer-ws\s*\{[^}]*width:\s*100%[^}]*min-height:\s*36px[^}]*border-radius:\s*var\(--radius-surface\)/s,
    );
    expect(styles).toMatch(/\.composer-ws\s*\{[^}]*--workspace-tab-bg:\s*#244c59/s);
    expect(styles).toMatch(/\.composer-ws\s*\{[^}]*--workspace-tab-text:\s*#dce9ed/s);
  });

  it("matches the compact glass project menu and selected-row treatment", () => {
    expect(styles).toMatch(
      /\.ws-menu\s*\{[^}]*bottom:\s*calc\(100% \+ 10px\)[^}]*width:\s*min\(260px, 100%\)[^}]*backdrop-filter:\s*blur\(22px\)/s,
    );
    expect(styles).not.toMatch(
      /@keyframes workspace-menu-in\s*\{[^}]*translateY\(5px\)/s,
    );
    expect(composerSource).toContain("anchorTop - panelTop - 20");
    expect(styles).toMatch(/\.ws-search\s*\{[^}]*margin-bottom:\s*4px/s);
    expect(styles).toMatch(/\.ws-row\s*\{[^}]*min-height:\s*29px/s);
    expect(styles).toMatch(/\.ws-row\.selected\s*\{[^}]*background:/s);
    expect(styles).toMatch(/\.ws-actions::before\s*\{[^}]*height:\s*1px/s);
  });

  it("shows the current project and keeps the fixed actions outside search", () => {
    expect(composerSource).toContain(
      'aria-current={selected ? "true" : undefined}',
    );
    expect(composerSource).toContain("<WorkspaceCheckIcon />");
    expect(composerSource).toContain('placeholder="Search projects"');
    expect(composerSource).toContain("New project");
    expect(composerSource).toContain("Don&apos;t work in a project");
    expect(composerSource.indexOf('className="ws-actions"')).toBeGreaterThan(
      composerSource.indexOf('className="ws-list"'),
    );
  });

  it("keeps no-project sessions in Recents while using a safe cwd", () => {
    expect(settingsSource).toContain(
      'readonly defaultProjectMode: "project" | "none";',
    );
    expect(appSource).toContain("projectless: request.projectless === true");
    expect(appSource).toContain(
      "request.projectless !== true && projectName.length > 0",
    );
    expect(appSource).toContain('defaultProjectMode: "none"');
    expect(appSource).toContain("await window.agenc.defaultWorkspace()");
  });

  it("requires an explicit usable folder in project mode", () => {
    expect(configuredProjectCwd("project", "", "/Users/dev")).toBeNull();
    expect(
      configuredProjectCwd("project", "/Users/dev", "/Users/dev"),
    ).toBeNull();
    expect(
      configuredProjectCwd("project", "/Users/dev/", "/Users/dev"),
    ).toBeNull();
    expect(
      configuredProjectCwd("project", "/Users/dev/work", "/Users/dev"),
    ).toBe("/Users/dev/work");
    expect(
      configuredProjectCwd("none", "/Users/dev/work", "/Users/dev"),
    ).toBeNull();
    expect(appSource).toContain('messageHint: "Choose a project to start."');
    expect(appSource).toContain("projectPicker.focus()");
    // The Goal gets the same resolved cwd (and the home modes for its chat).
    expect(appSource).toContain("divertToGoal(content, cwd, undefined, chatModes)");
  });

  it("parents the native project picker to the invoking window", () => {
    expect(ipcSource).toContain(
      "BrowserWindow.fromWebContents(event.sender)",
    );
    expect(ipcSource).toContain(
      "dialog.showOpenDialog(owner, options)",
    );
  });
});
