/**
 * Every shortcut the renderer actually handles, in one list.
 * Settings rows and the keyboard shortcuts sheet both read it.
 * Modifier names follow the platform: Cmd and Option on macOS, Ctrl and Alt elsewhere.
 */
import { sendKeys } from "./sendShortcut.js";
import {
  DEFAULT_SHORTCUT_MODEL_PICKER,
  DEFAULT_SHORTCUT_NEW_SESSION,
  DEFAULT_SHORTCUT_RECONNECT,
} from "./settings.js";
import { settingRows, type SettingRow } from "./settingsSearch.js";

export const SHORTCUT_SHEET_CLOSE_KEY = "Escape";

export interface ShortcutContext {
  readonly platform: string;
  readonly shortcutNewSession: string;
  readonly shortcutReconnect: string;
  readonly shortcutModelPicker: string;
  readonly modifiedSend: boolean;
}

/** Cmd on macOS, Ctrl everywhere else. Same split as sendKeys. */
export function primaryModifier(platform: string): "Cmd" | "Ctrl" {
  return platform === "darwin" ? "Cmd" : "Ctrl";
}

/** Option on macOS, Alt everywhere else. */
export function altModifier(platform: string): "Option" | "Alt" {
  return platform === "darwin" ? "Option" : "Alt";
}

export function shortcutSheetKeys(platform: string): readonly string[] {
  return [primaryModifier(platform), "/"];
}

export function isShortcutSheetChord(
  event: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "repeat" | "isComposing">,
  platform: string,
): boolean {
  if (event.repeat || event.isComposing || event.altKey || event.shiftKey) return false;
  const slash = event.key === "/" || event.code === "Slash";
  if (!slash) return false;
  const primary = platform === "darwin" ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return primary;
}

export function isShortcutSheetClose(event: Pick<KeyboardEvent, "key">): boolean {
  return event.key === SHORTCUT_SHEET_CLOSE_KEY;
}

/** The stored accelerator, in the words this platform uses. */
export function acceleratorKeys(accel: string, platform: string): readonly string[] {
  return accel.split("+").filter((part) => part.length > 0).map((part) => acceleratorPart(part, platform));
}

function acceleratorPart(part: string, platform: string): string {
  const token = part.toLowerCase();
  if (token === "commandorcontrol" || token === "cmdorctrl") return primaryModifier(platform);
  if (token === "command" || token === "cmd" || token === "meta") return "Cmd";
  if (token === "control" || token === "ctrl") return "Ctrl";
  if (token === "alt" || token === "option") return altModifier(platform);
  if (token === "shift") return "Shift";
  if (token === "super") return "Super";
  if (part.length === 1) return part.toUpperCase();
  return part;
}

function chosenAccelerator(value: string, fallback: string, platform: string): readonly string[] {
  const source = value.trim().length > 0 ? value : fallback;
  return acceleratorKeys(source, platform);
}

function tokenLabel(token: string, platform: string): string {
  switch (token) {
    case "primary": return primaryModifier(platform);
    case "alt": return altModifier(platform);
    case "shift": return "Shift";
    case "ctrl": return "Ctrl";
    case "up": return "↑";
    case "down": return "↓";
    case "left": return "←";
    case "right": return "→";
    case "home": return "Home";
    case "end": return "End";
    case "enter": return "Enter";
    case "tab": return "Tab";
    case "escape": return SHORTCUT_SHEET_CLOSE_KEY;
    case "space": return "Space";
    case "delete": return "Delete";
    case "backspace": return "Backspace";
    case "menu": return "Menu";
    default: return token;
  }
}

type GroupId = "general" | "messages" | "find" | "questions" | "pictures" | "panes" | "menus";

const GROUP_LABELS: Readonly<Record<GroupId, string>> = {
  general: "General",
  messages: "Messages",
  find: "Find",
  questions: "Questions and approvals",
  pictures: "Pictures",
  panes: "Panes and pages",
  menus: "Menus, lists, and dialogs",
};

export const SHORTCUT_ROWS = settingRows("shortcuts", {
  newSession: { name: "New session", desc: "Start with your session defaults.", also: ["new chat"] },
  reconnect: { name: "Reconnect to the daemon", desc: "Reconnect without restarting the daemon." },
  modelPicker: { name: "Open the model picker", desc: "Choose a model from the chat screen." },
  history: { name: "Recall sent messages in an empty chat box", also: ["up", "down", "history"] },
  send: { name: "Send the message", also: ["enter"] },
  newline: { name: "Insert a newline", also: ["shift enter", "line break"] },
  searchSessions: { name: "Search sessions", also: ["ctrl k", "cmd k"] },
  searchSettings: { name: "Search settings", also: ["ctrl f", "cmd f", "find"] },
});

interface ShortcutItem {
  readonly id: string;
  readonly group: GroupId;
  readonly name: string;
  readonly detail?: string;
  /** Drawn as a Settings row. The sheet lists these and the rest. */
  readonly inSettings: boolean;
  readonly keys: (ctx: ShortcutContext) => readonly (readonly string[])[];
}

function fixed(chords: readonly (readonly string[])[]): ShortcutItem["keys"] {
  return (ctx) => chords.map((chord) => chord.map((token) => tokenLabel(token, ctx.platform)));
}

function digits(): readonly (readonly string[])[] {
  return ["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => [digit]);
}

/**
 * Handlers found under src/renderer (keydown listeners and onKeyDown).
 * A key is listed only when some handler reads it.
 */
export const SHORTCUT_CATALOG: readonly ShortcutItem[] = [
  { id: "openSheet", group: "general", name: "Keyboard shortcuts", detail: "Opens this list.", inSettings: false, keys: (ctx) => [shortcutSheetKeys(ctx.platform)] },
  { id: "newSession", group: "general", name: SHORTCUT_ROWS.newSession.name, detail: SHORTCUT_ROWS.newSession.desc, inSettings: true, keys: (ctx) => [chosenAccelerator(ctx.shortcutNewSession, DEFAULT_SHORTCUT_NEW_SESSION, ctx.platform)] },
  { id: "reconnect", group: "general", name: SHORTCUT_ROWS.reconnect.name, detail: SHORTCUT_ROWS.reconnect.desc, inSettings: true, keys: (ctx) => [chosenAccelerator(ctx.shortcutReconnect, DEFAULT_SHORTCUT_RECONNECT, ctx.platform)] },
  { id: "modelPicker", group: "general", name: SHORTCUT_ROWS.modelPicker.name, detail: SHORTCUT_ROWS.modelPicker.desc, inSettings: true, keys: (ctx) => [chosenAccelerator(ctx.shortcutModelPicker, DEFAULT_SHORTCUT_MODEL_PICKER, ctx.platform)] },
  { id: "searchSessions", group: "general", name: SHORTCUT_ROWS.searchSessions.name, inSettings: true, keys: fixed([["primary", "K"]]) },
  { id: "searchSettings", group: "general", name: SHORTCUT_ROWS.searchSettings.name, detail: "While Settings is open.", inSettings: true, keys: fixed([["primary", "F"]]) },

  { id: "send", group: "messages", name: SHORTCUT_ROWS.send.name, detail: "The key you chose in Settings.", inSettings: true, keys: (ctx) => [sendKeys(ctx.modifiedSend, ctx.platform)] },
  { id: "newline", group: "messages", name: SHORTCUT_ROWS.newline.name, detail: "The key that does not send.", inSettings: true, keys: (ctx) => [ctx.modifiedSend ? ["Enter"] : ["Shift", "Enter"]] },
  { id: "history", group: "messages", name: SHORTCUT_ROWS.history.name, inSettings: true, keys: fixed([["up"], ["down"]]) },
  { id: "completeSuggestion", group: "messages", name: "Complete a suggestion", detail: "In the chat box, when a suggestion list is open.", inSettings: false, keys: fixed([["enter"], ["tab"]]) },
  { id: "dismissSuggestion", group: "messages", name: "Dismiss suggestions", detail: "In the chat box.", inSettings: false, keys: fixed([["escape"]]) },
  { id: "queueEdit", group: "messages", name: "Save a queued message edit", inSettings: false, keys: fixed([["enter"]]) },
  { id: "queueCancel", group: "messages", name: "Cancel a queued message edit", inSettings: false, keys: fixed([["escape"]]) },

  { id: "findInChat", group: "find", name: "Find in the chat", detail: "While a chat is on screen.", inSettings: false, keys: fixed([["primary", "F"]]) },
  { id: "findNext", group: "find", name: "Next match", inSettings: false, keys: fixed([["enter"]]) },
  { id: "findPrevious", group: "find", name: "Previous match", inSettings: false, keys: fixed([["shift", "enter"]]) },
  { id: "findClose", group: "find", name: "Close find", inSettings: false, keys: fixed([["escape"]]) },

  { id: "answerChoice", group: "questions", name: "Answer a numbered choice", detail: "On a question or approval sheet. A digit typed into a field stays text.", inSettings: false, keys: fixed(digits()) },
  { id: "ownAnswer", group: "questions", name: "Send your own answer", detail: "In the answer box of a question.", inSettings: false, keys: fixed([["enter"]]) },
  { id: "skipQuestion", group: "questions", name: "Skip an agent question", detail: "When the question shows a skip control.", inSettings: false, keys: fixed([["escape"]]) },
  { id: "declineProviders", group: "questions", name: "Decline using another provider", inSettings: false, keys: fixed([["escape"]]) },
  { id: "declineSetup", group: "questions", name: "Decline a local model or runtime", detail: "Escape is the explicit no.", inSettings: false, keys: fixed([["escape"]]) },

  { id: "pictureMove", group: "pictures", name: "Previous or next picture", inSettings: false, keys: fixed([["left"], ["right"]]) },
  { id: "picturePan", group: "pictures", name: "Pan a zoomed picture", inSettings: false, keys: fixed([["shift", "left"], ["shift", "right"], ["shift", "up"], ["shift", "down"]]) },
  { id: "pictureZoomIn", group: "pictures", name: "Zoom in", inSettings: false, keys: fixed([["+"], ["="]]) },
  { id: "pictureZoomOut", group: "pictures", name: "Zoom out", inSettings: false, keys: fixed([["-"]]) },
  { id: "pictureFit", group: "pictures", name: "Fit the picture", inSettings: false, keys: fixed([["0"]]) },
  { id: "pictureCopy", group: "pictures", name: "Copy the picture", detail: "Ctrl or Cmd, on every system.", inSettings: false, keys: fixed([["ctrl", "C"], ["Cmd", "C"]]) },
  { id: "pictureSave", group: "pictures", name: "Save the picture", detail: "Ctrl or Cmd, on every system.", inSettings: false, keys: fixed([["ctrl", "S"], ["Cmd", "S"]]) },
  { id: "pictureClose", group: "pictures", name: "Close the picture", inSettings: false, keys: fixed([["escape"]]) },

  { id: "terminalTab", group: "panes", name: "Focus the terminal tab", detail: "Control+F6 on every system, including macOS.", inSettings: false, keys: fixed([["ctrl", "F6"]]) },
  { id: "closeTab", group: "panes", name: "Close the selected tab", detail: "Browser or terminal tab.", inSettings: false, keys: fixed([["delete"]]) },
  { id: "browserGo", group: "panes", name: "Open a typed address", detail: "In the browser bar.", inSettings: false, keys: fixed([["enter"]]) },
  { id: "browserRevert", group: "panes", name: "Restore the address", detail: "In the browser bar.", inSettings: false, keys: fixed([["escape"]]) },
  { id: "resizePanes", group: "panes", name: "Resize stacked panes", detail: "Up and Down move the split. Home and End jump to the ends.", inSettings: false, keys: fixed([["up"], ["down"], ["home"], ["end"]]) },
  { id: "sshSend", group: "panes", name: "Send an SSH message", detail: "Ctrl or Cmd, on every system.", inSettings: false, keys: fixed([["ctrl", "enter"], ["Cmd", "enter"]]) },
  { id: "hireSubmit", group: "panes", name: "Submit a hire", detail: "Ctrl or Cmd, on every system.", inSettings: false, keys: fixed([["ctrl", "enter"], ["Cmd", "enter"]]) },
  { id: "hireCancel", group: "panes", name: "Cancel a hire", inSettings: false, keys: fixed([["escape"]]) },
  { id: "projectMenu", group: "panes", name: "Open a project menu", inSettings: false, keys: fixed([["shift", "F10"], ["menu"]]) },
  { id: "gitOpen", group: "panes", name: "Open a pull request", detail: "On a pull request row.", inSettings: false, keys: fixed([["enter"]]) },
  { id: "openLink", group: "panes", name: "Open a web address", detail: "On an address in Market.", inSettings: false, keys: fixed([["enter"]]) },

  { id: "moveMenu", group: "menus", name: "Move in a menu, list, chart, or dial", inSettings: false, keys: fixed([["up"], ["down"], ["left"], ["right"]]) },
  { id: "jumpEnds", group: "menus", name: "First or last item", inSettings: false, keys: fixed([["home"], ["end"]]) },
  { id: "moveTabs", group: "menus", name: "Move across tabs", inSettings: false, keys: fixed([["left"], ["right"], ["home"], ["end"]]) },
  { id: "openMenu", group: "menus", name: "Open a menu from its button", inSettings: false, keys: fixed([["up"], ["down"]]) },
  { id: "leaveMenu", group: "menus", name: "Leave a menu", inSettings: false, keys: fixed([["escape"], ["tab"]]) },
  { id: "sideList", group: "menus", name: "Close a side list", detail: "The arrow that points back at the menu.", inSettings: false, keys: fixed([["left"], ["right"]]) },
  { id: "activate", group: "menus", name: "Activate the focused control", inSettings: false, keys: fixed([["enter"], ["space"]]) },
  { id: "dialogTab", group: "menus", name: "Keep Tab inside a dialog", detail: "Skill details and the secret prompt.", inSettings: false, keys: fixed([["tab"], ["shift", "tab"]]) },
  { id: "applyField", group: "menus", name: "Apply a number or your name", detail: "In Settings.", inSettings: false, keys: fixed([["enter"]]) },
  { id: "saveSecret", group: "menus", name: "Save a secret", inSettings: false, keys: fixed([["enter"]]) },
  { id: "marketSave", group: "menus", name: "Save a market password or agent name", inSettings: false, keys: fixed([["enter"]]) },
  { id: "marketRenameCancel", group: "menus", name: "Cancel renaming an agent", inSettings: false, keys: fixed([["escape"]]) },
  { id: "settingsSearchMove", group: "menus", name: "Move through settings search", inSettings: false, keys: fixed([["down"], ["up"]]) },
  { id: "settingsSearchOpen", group: "menus", name: "Open a settings search result", inSettings: false, keys: fixed([["enter"]]) },
  { id: "settingsSearchClear", group: "menus", name: "Clear settings search", inSettings: false, keys: fixed([["escape"]]) },
  { id: "sessionSearchMove", group: "menus", name: "Move through session search", inSettings: false, keys: fixed([["down"], ["up"]]) },
  { id: "sessionSearchOpen", group: "menus", name: "Open the highlighted session or model", inSettings: false, keys: fixed([["enter"]]) },
  { id: "resetShortcut", group: "menus", name: "Reset the shortcut you are editing", detail: "While a shortcut button is listening.", inSettings: false, keys: fixed([["backspace"]]) },
  { id: "cancelShortcutEdit", group: "menus", name: "Cancel shortcut editing", detail: "While a shortcut button is listening.", inSettings: false, keys: fixed([["escape"]]) },
  { id: "close", group: "menus", name: "Close a sheet, menu, dialog, or viewer", detail: "A secret prompt that is saving ignores Escape.", inSettings: false, keys: () => [[SHORTCUT_SHEET_CLOSE_KEY]] },
];

export interface ShortcutSheetItem {
  readonly id: string;
  readonly name: string;
  readonly detail?: string;
  readonly chords: readonly (readonly string[])[];
}

export interface ShortcutSheetGroup {
  readonly id: string;
  readonly label: string;
  readonly items: readonly ShortcutSheetItem[];
}

export function shortcutSheetGroups(ctx: ShortcutContext): readonly ShortcutSheetGroup[] {
  const groups: { id: GroupId; label: string; items: ShortcutSheetItem[] }[] = [];
  for (const item of SHORTCUT_CATALOG) {
    let group = groups.find((entry) => entry.id === item.group);
    if (group === undefined) {
      group = { id: item.group, label: GROUP_LABELS[item.group], items: [] };
      groups.push(group);
    }
    group.items.push({
      id: item.id,
      name: item.name,
      ...(item.detail === undefined ? {} : { detail: item.detail }),
      chords: item.keys(ctx),
    });
  }
  return groups;
}

const catalogItem = (id: string): ShortcutItem => {
  const item = SHORTCUT_CATALOG.find((entry) => entry.id === id);
  if (item === undefined) throw new Error(`Unknown shortcut ${id}`);
  return item;
};

/** Fixed rows under Settings > Shortcuts, with this platform's key names. */
export function settingsFixedShortcuts(platform: string): readonly { readonly row: SettingRow; readonly keys: readonly string[] }[] {
  const ctx: ShortcutContext = {
    platform,
    shortcutNewSession: DEFAULT_SHORTCUT_NEW_SESSION,
    shortcutReconnect: DEFAULT_SHORTCUT_RECONNECT,
    shortcutModelPicker: DEFAULT_SHORTCUT_MODEL_PICKER,
    modifiedSend: false,
  };
  return (["history", "searchSessions", "searchSettings"] as const).map((id) => ({
    row: SHORTCUT_ROWS[id],
    keys: catalogItem(id).keys(ctx).flat(),
  }));
}

/** Send and newline, following the person's send choice. */
export function messageShortcutKeys(id: "send" | "newline", modifiedSend: boolean, platform: string): readonly string[] {
  const ctx: ShortcutContext = {
    platform,
    shortcutNewSession: DEFAULT_SHORTCUT_NEW_SESSION,
    shortcutReconnect: DEFAULT_SHORTCUT_RECONNECT,
    shortcutModelPicker: DEFAULT_SHORTCUT_MODEL_PICKER,
    modifiedSend,
  };
  return catalogItem(id).keys(ctx)[0] ?? [];
}
