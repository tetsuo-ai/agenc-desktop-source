import type { MenuItemConstructorOptions } from "electron";

export interface MenuShortcuts {
  readonly suspended?: boolean;
  readonly newSession: string;
  readonly reconnect: string;
  readonly modelPicker: string;
}

export const DEFAULT_MENU_SHORTCUTS: MenuShortcuts = {
  newSession: "CommandOrControl+N",
  reconnect: "CommandOrControl+R",
  modelPicker: "CommandOrControl+M",
};

interface ApplicationMenuActions {
  readonly resizeUi?: (delta: -1 | 0 | 1) => void;
  readonly newSession: () => void;
  readonly modelPicker: () => void;
  readonly reconnect: () => void;
  readonly reloadDaemon: () => void;
  readonly openAbout: () => void;
  readonly openNotices: () => void;
}

interface ApplicationMenuTemplateOptions {
  readonly platform: NodeJS.Platform;
  readonly appName: string;
  readonly shortcuts?: MenuShortcuts;
  readonly actions: ApplicationMenuActions;
}

function configuredShortcut(value: string | undefined, fallback: string): string {
  return value !== undefined && value.length > 0 ? value : fallback;
}

function resolvedShortcuts(shortcuts: MenuShortcuts | undefined): MenuShortcuts {
  return {
    newSession: configuredShortcut(
      shortcuts?.newSession,
      DEFAULT_MENU_SHORTCUTS.newSession,
    ),
    reconnect: configuredShortcut(
      shortcuts?.reconnect,
      DEFAULT_MENU_SHORTCUTS.reconnect,
    ),
    modelPicker: configuredShortcut(
      shortcuts?.modelPicker,
      DEFAULT_MENU_SHORTCUTS.modelPicker,
    ),
  };
}

/**
 * Builds the application menu without touching Electron globals. Keeping the
 * Edit menu in this shared template is important: Electron wires its native
 * cut/copy/paste selectors through that role, including for web text fields.
 */
export function buildApplicationMenuTemplate({
  platform,
  appName,
  shortcuts: configuredShortcuts,
  actions,
}: ApplicationMenuTemplateOptions): MenuItemConstructorOptions[] {
  const shortcuts = resolvedShortcuts(configuredShortcuts);
  const isMac = platform === "darwin";

  return [
    ...(isMac
      ? [
          {
            label: appName,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { role: "quit" as const },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Session…",
          accelerator: shortcuts.newSession,
          click: actions.newSession,
        },
        {
          label: "Model Picker…",
          accelerator: shortcuts.modelPicker,
          click: actions.modelPicker,
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "Daemon",
      submenu: [
        {
          label: "Reconnect",
          accelerator: shortcuts.reconnect,
          click: actions.reconnect,
        },
        {
          label: "Reload daemon config",
          click: actions.reloadDaemon,
        },
      ],
    },
    {
      label: "View",
      submenu: [
          { label: "Zoom In", accelerator: "CommandOrControl+=", click: () => actions.resizeUi?.(1) },
          { label: "Zoom In", visible: false, accelerator: "CommandOrControl+Plus", click: () => actions.resizeUi?.(1) },
          { label: "Zoom Out", accelerator: "CommandOrControl+-", click: () => actions.resizeUi?.(-1) },
          { label: "Actual Size", accelerator: "CommandOrControl+0", click: () => actions.resizeUi?.(0) },
        // Reconnect owns Cmd/Ctrl+R; window reload must not steal it.
        { role: "reload", accelerator: "" },
        { role: "forceReload", accelerator: "" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      role: "help",
      submenu: [
        {
          label: "About AgenC",
          click: actions.openAbout,
        },
        {
          label: "Open Source Notices",
          click: actions.openNotices,
        },
      ],
    },
  ];
}
