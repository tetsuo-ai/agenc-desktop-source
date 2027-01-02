import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it } from "vitest";

import {
  buildApplicationMenuTemplate,
  DEFAULT_MENU_SHORTCUTS,
  type MenuShortcuts,
} from "../src/main/app-menu.js";

const actions = {
  newSession: () => {},
  modelPicker: () => {},
  reconnect: () => {},
  reloadDaemon: () => {},
  openAbout: () => {},
  openNotices: () => {},
};

it("routes both zoom-in keys, zoom out and reset to the UI setting", () => {
  const changes: number[] = [];
  const template = buildApplicationMenuTemplate({
    platform: "linux", appName: "AgenC",
    actions: { ...actions, resizeUi: delta => changes.push(delta) },
  });
  const view = template.find(item => item.label === "View");
  const entries = Array.isArray(view?.submenu) ? view.submenu : [];
  for (const entry of entries.filter(item => ["Zoom In", "Zoom Out", "Actual Size"].includes(String(item.label)))) {
    (entry.click as (() => void))();
    expect(entry.accelerator).toBe(["CommandOrControl+=", "CommandOrControl+Plus", "CommandOrControl+-", "CommandOrControl+0"][changes.length - 1]);
  }
  expect(changes).toEqual([1, 1, -1, 0]);
});

describe("Help menu", () => {
  it("opens the open source notices", () => {
    let opened = 0;
    const template = buildApplicationMenuTemplate({
      platform: "darwin",
      appName: "AgenC",
      shortcuts: DEFAULT_MENU_SHORTCUTS,
      actions: { ...actions, openNotices: () => { opened += 1; } },
    });
    const help = template.find((item) => item.role === "help");
    const item = Array.isArray(help?.submenu)
      ? help.submenu.find((entry) => entry.label === "Open Source Notices")
      : undefined;
    expect(item).toBeDefined();
    (item?.click as (() => void) | undefined)?.();
    expect(opened).toBe(1);
  });
});

function menuAccelerator(
  template: MenuItemConstructorOptions[],
  menuLabel: string,
  itemLabel: string,
): string | undefined {
  const menu = template.find((item) => item.label === menuLabel);
  if (!Array.isArray(menu?.submenu)) return undefined;
  return menu.submenu.find((item) => item.label === itemLabel)?.accelerator;
}

function menuRoles(
  template: MenuItemConstructorOptions[],
  menuLabel: string,
): Array<MenuItemConstructorOptions["role"]> {
  const menu = template.find((item) => item.label === menuLabel);
  if (!Array.isArray(menu?.submenu)) return [];
  return menu.submenu.map((item) => item.role);
}

function expectNativeEditMenu(
  platform: NodeJS.Platform,
  shortcuts?: MenuShortcuts,
): MenuItemConstructorOptions[] {
  const template = buildApplicationMenuTemplate({
    platform,
    appName: "AgenC",
    shortcuts,
    actions,
  });

  expect(template.filter((item) => item.role === "editMenu")).toEqual([
    { role: "editMenu" },
  ]);
  return template;
}

describe.each<NodeJS.Platform>(["darwin", "linux", "win32"])(
  "application menu on %s",
  (platform) => {
    it("includes the native Edit menu in the initial default build", () => {
      const template = expectNativeEditMenu(platform);

      expect(menuAccelerator(template, "File", "New Session…")).toBe(
        DEFAULT_MENU_SHORTCUTS.newSession,
      );
      expect(menuAccelerator(template, "File", "Model Picker…")).toBe(
        DEFAULT_MENU_SHORTCUTS.modelPicker,
      );
      expect(menuAccelerator(template, "Daemon", "Reconnect")).toBe(
        DEFAULT_MENU_SHORTCUTS.reconnect,
      );
    });

    it("retains the native Edit menu when custom shortcuts rebuild it", () => {
      const shortcuts: MenuShortcuts = {
        newSession: "CommandOrControl+Shift+N",
        reconnect: "CommandOrControl+Shift+R",
        modelPicker: "CommandOrControl+Shift+M",
      };
      const template = expectNativeEditMenu(platform, shortcuts);

      expect(menuAccelerator(template, "File", "New Session…")).toBe(
        shortcuts.newSession,
      );
      expect(menuAccelerator(template, "File", "Model Picker…")).toBe(
        shortcuts.modelPicker,
      );
      expect(menuAccelerator(template, "Daemon", "Reconnect")).toBe(
        shortcuts.reconnect,
      );
    });

    it("falls back from empty custom shortcuts without losing Edit", () => {
      const template = expectNativeEditMenu(platform, {
        newSession: "",
        reconnect: "",
        modelPicker: "",
      });

      expect(menuAccelerator(template, "File", "New Session…")).toBe(
        DEFAULT_MENU_SHORTCUTS.newSession,
      );
      expect(menuAccelerator(template, "File", "Model Picker…")).toBe(
        DEFAULT_MENU_SHORTCUTS.modelPicker,
      );
      expect(menuAccelerator(template, "Daemon", "Reconnect")).toBe(
        DEFAULT_MENU_SHORTCUTS.reconnect,
      );
    });

    it("keeps renderer chrome zoom under the UI-size setting's control", () => {
      const template = expectNativeEditMenu(platform);

      expect(menuRoles(template, "View")).not.toContain("resetZoom");
      expect(menuRoles(template, "View")).not.toContain("zoomIn");
      expect(menuRoles(template, "View")).not.toContain("zoomOut");
    });
  },
);
