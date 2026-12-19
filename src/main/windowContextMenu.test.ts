import { describe, expect, it, vi } from "vitest";
import type { ContextMenuParams, MenuItemConstructorOptions } from "electron";
import { installWindowContextMenu, windowContextMenuItems } from "./windowContextMenu.js";

const native = vi.hoisted(() => ({ popup: vi.fn(), writeText: vi.fn() }));
vi.mock("electron", () => ({
  clipboard: { writeText: native.writeText },
  Menu: { buildFromTemplate: () => ({ popup: native.popup }) },
}));

const flags: ContextMenuParams["editFlags"] = {
  canUndo: false, canRedo: false, canCut: false, canCopy: false, canPaste: true,
  canDelete: false, canSelectAll: true, canEditRichly: false,
};
const context: Parameters<typeof windowContextMenuItems>[0] = {
  isEditable: false, editFlags: flags, misspelledWord: "", dictionarySuggestions: [],
  spellcheckEnabled: false, formControlType: "none", selectionText: "", linkURL: "",
  mediaType: "none", hasImageContents: false, srcURL: "", x: 22, y: 34,
};
const example = {
  ...context, isEditable: true, spellcheckEnabled: true, formControlType: "text-area" as const,
  misspelledWord: "teh", dictionarySuggestions: ["the", "tech", "the"],
};
function fixture() {
  return {
    spellcheck: true, edit: vi.fn(), replace: vi.fn(), addWord: vi.fn(),
    canOpenLink: (url: string) => url.startsWith("https:"), openLink: vi.fn(),
    copyLink: vi.fn(), copyImage: vi.fn(), saveImage: vi.fn(),
  };
}
function click(items: MenuItemConstructorOptions[], label: string) {
  const item = items.find(item => item.label === label);
  expect(item?.enabled).not.toBe(false);
  expect(item?.click).toBeTypeOf("function");
  (item!.click as () => void)();
}

describe("desktop native context menu", () => {
  it("replaces the misspelling and adds the original word to the dictionary", () => {
    const actions = fixture();
    const items = windowContextMenuItems(example, actions);
    expect(items.slice(0, 3).map(item => item.label)).toEqual(["the", "tech", "Add to Dictionary"]);
    click(items, "the");
    click(items, "Add to Dictionary");
    expect(actions.replace).toHaveBeenCalledWith("the");
    expect(actions.addWord).toHaveBeenCalledWith("teh");
  });

  it("uses Chromium’s reported misspelling even when its context-menu flag is false", () => {
    const actions = fixture();
    const linuxContext = { ...example, spellcheckEnabled: false };
    const items = windowContextMenuItems(linuxContext, actions);
    click(items, "the");
    click(items, "Add to Dictionary");
    expect(actions.replace).toHaveBeenCalledWith("the");
    expect(actions.addWord).toHaveBeenCalledWith("teh");
    expect(windowContextMenuItems(linuxContext, { ...actions, spellcheck: false })
      .map(item => item.label)).not.toContain("Add to Dictionary");
  });

  it("keeps editing commands without spellcheck or in password fields", () => {
    for (const items of [
      windowContextMenuItems(example, { ...fixture(), spellcheck: false }),
      windowContextMenuItems({ ...example, formControlType: "input-password" }, fixture()),
    ]) {
      expect(items.flatMap(item => item.label ?? [])).toEqual(["Undo", "Redo", "Cut", "Copy", "Paste", "Select All"]);
      expect(items.filter(item => item.enabled === false).map(item => item.label)).toEqual(["Undo", "Redo", "Cut", "Copy"]);
    }
  });

  it("dispatches enabled edit commands and copies a chat selection", () => {
    const actions = fixture();
    const enabled = { ...flags, canUndo: true, canRedo: true, canCut: true, canCopy: true };
    const items = windowContextMenuItems({ ...example, editFlags: enabled }, actions);
    for (const label of ["Undo", "Redo", "Cut", "Copy", "Paste", "Select All"]) click(items, label);
    expect(actions.edit.mock.calls.flat()).toEqual(["undo", "redo", "cut", "copy", "paste", "selectAll"]);
    const selection = windowContextMenuItems({ ...context, selectionText: "Selected", editFlags: enabled }, actions);
    expect(selection.map(item => item.label)).toEqual(["Copy"]);
    click(selection, "Copy");
    expect(actions.edit).toHaveBeenLastCalledWith("copy");
    expect(windowContextMenuItems(context, actions)).toEqual([]);
  });

  it("routes link actions through the shell link policy and supports displayed images", () => {
    const actions = fixture();
    const link = "https://example.test/";
    const media = "agenc-media://%2Ftmp%2Fexample.png";
    const items = windowContextMenuItems({
      ...context, linkURL: link, mediaType: "image", hasImageContents: true, srcURL: media,
    }, actions);
    click(items, "Open Link");
    click(items, "Copy Link");
    click(items, "Copy Image");
    click(items, "Save Image As…");
    expect(actions.openLink).toHaveBeenCalledWith(link);
    expect(actions.copyLink).toHaveBeenCalledWith(link);
    expect(actions.copyImage).toHaveBeenCalledWith(22, 34);
    expect(actions.saveImage).toHaveBeenCalledWith(media);
    expect(windowContextMenuItems({ ...context, linkURL: "http://example.test/" }, actions)[0]?.enabled).toBe(false);
    expect(windowContextMenuItems({ ...context, linkURL: "file:///tmp/example.png" }, actions)).toEqual([]);
    const unsupported = windowContextMenuItems({
      ...context, mediaType: "image", hasImageContents: true, srcURL: "file:///tmp/example.png",
    }, actions);
    expect(unsupported.find(item => item.label === "Save Image As…")?.enabled).toBe(false);
  });

  it("handles native keyboard or mouse context events in the shell frame only", () => {
    const frame = {};
    let listener: (event: unknown, params: unknown) => void = () => {};
    const window = { webContents: {
      mainFrame: frame, session: { isSpellCheckerEnabled: () => true },
      on: (_name: string, cb: typeof listener) => { listener = cb; },
    } };
    const shellUrl = "file:///example/index.html";
    installWindowContextMenu(window as never, shellUrl, fixture());
    listener({}, { ...example, frame: {}, frameURL: shellUrl, menuSourceType: "mouse" });
    listener({}, { ...example, frame, frameURL: "https://example.test", menuSourceType: "mouse" });
    expect(native.popup).not.toHaveBeenCalled();
    for (const source of ["keyboard", "mouse"]) {
      listener({}, { ...example, frame, frameURL: shellUrl, menuSourceType: source });
      expect(native.popup).toHaveBeenLastCalledWith({ window, sourceType: source });
    }
  });
});
