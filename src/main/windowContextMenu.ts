import { clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions } from "electron";
import { httpsLink } from "../shared/httpsLink.js";
import { mediaPathFromUrl } from "./mediaProtocol.js";

type Command = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";
type Context = Pick<ContextMenuParams,
  "isEditable" | "editFlags" | "misspelledWord" | "dictionarySuggestions" |
  "spellcheckEnabled" | "formControlType" | "selectionText" | "linkURL" |
  "mediaType" | "hasImageContents" | "srcURL" | "x" | "y"
>;

interface Actions {
  readonly spellcheck: boolean;
  readonly edit: (command: Command) => void;
  readonly replace: (word: string) => void;
  readonly addWord: (word: string) => void;
  readonly canOpenLink: (url: string) => boolean;
  readonly openLink: (url: string) => void;
  readonly copyLink: (url: string) => void;
  readonly copyImage: (x: number, y: number) => void;
  readonly saveImage: (url: string) => void;
}

const EDIT_ITEMS = [
  ["Undo", "undo", "canUndo"],
  ["Redo", "redo", "canRedo"],
  ["Cut", "cut", "canCut"],
  ["Copy", "copy", "canCopy"],
  ["Paste", "paste", "canPaste"],
  ["Select All", "selectAll", "canSelectAll"],
] as const;
const separator = { type: "separator" } as const;

function webLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && !!parsed.hostname;
  } catch { return false; }
}

function saveableImage(url: string): boolean {
  return httpsLink(url) !== undefined ||
    (mediaPathFromUrl(url) !== null && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(mediaPathFromUrl(url) ?? "")) ||
    /^data:image\/(png|jpeg|gif|webp|avif);base64,/i.test(url);
}

export function windowContextMenuItems(params: Context, actions: Actions): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  const addGroup = (group: MenuItemConstructorOptions[]): void => {
    if (!group.length) return;
    if (items.length) items.push(separator);
    items.push(...group);
  };

  if (params.isEditable) {
    const word = params.misspelledWord;
    // Electron 33 on Linux can report a misspelling with params.spellcheckEnabled false.
    if (actions.spellcheck && word && params.formControlType !== "input-password") {
      const suggestions = [...new Set(params.dictionarySuggestions)].filter(Boolean).slice(0, 5);
      addGroup([
        ...suggestions.map(suggestion => ({ label: suggestion, click: () => actions.replace(suggestion) })),
        { label: "Add to Dictionary", click: () => actions.addWord(word) },
      ]);
    }
    addGroup([
      ...EDIT_ITEMS.slice(0, 2).map(([label, cmd, flag]) => ({
        label, enabled: params.editFlags[flag], click: () => actions.edit(cmd),
      })),
      separator,
      ...EDIT_ITEMS.slice(2).map(([label, cmd, flag]) => ({
        label, enabled: params.editFlags[flag], click: () => actions.edit(cmd),
      })),
    ]);
  } else if (params.selectionText && params.editFlags.canCopy) {
    addGroup([{ label: "Copy", click: () => actions.edit("copy") }]);
  }

  const link = params.linkURL;
  if (webLink(link)) {
    addGroup([
      { label: "Open Link", enabled: actions.canOpenLink(link), click: () => actions.openLink(link) },
      { label: "Copy Link", click: () => actions.copyLink(link) },
    ]);
  }

  if (params.mediaType === "image" && params.hasImageContents) {
    const { x, y, srcURL } = params;
    addGroup([
      { label: "Copy Image", click: () => actions.copyImage(x, y) },
      { label: "Save Image As…", enabled: saveableImage(srcURL), click: () => {
        if (saveableImage(srcURL)) actions.saveImage(srcURL);
      } },
    ]);
  }
  return items;
}

/** Chromium provides the same hit-test for pointer and keyboard context menus. */
export function installWindowContextMenu(
  window: BrowserWindow,
  shellUrl: string,
  links: Pick<Actions, "canOpenLink" | "openLink">,
): void {
  const contents = window.webContents;
  contents.on("context-menu", (_event, params) => {
    if (params.frame !== contents.mainFrame || params.frameURL !== shellUrl) return;
    const items = windowContextMenuItems(params, {
      ...links,
      spellcheck: contents.session.isSpellCheckerEnabled(),
      edit: cmd => contents[cmd](),
      replace: word => contents.replaceMisspelling(word),
      addWord: word => { contents.session.addWordToSpellCheckerDictionary(word); },
      copyLink: url => clipboard.writeText(url),
      copyImage: (x, y) => contents.copyImageAt(x, y),
      saveImage: url => contents.downloadURL(url),
    });
    if (items.length) Menu.buildFromTemplate(items).popup({ window, sourceType: params.menuSourceType });
  });
}
