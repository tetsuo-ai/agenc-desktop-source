import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { RestoreBackup } from "./RestoreBackup.js";

const BACKUP_PRIVACY_HINT = "Keep backup files private. Use only a backup you recognize.";
const INFO = { createdAt: Date.UTC(2026, 11, 1), main: "FictionalMainAddress1111", agents: 2 };

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function hintCount(html: string): number {
  return html.split(BACKUP_PRIVACY_HINT).length - 1;
}

describe("privacy reminder by the backup file chooser", () => {
  it("is visible before any file is selected, next to the chooser and tied to it", () => {
    const html = renderToStaticMarkup(createElement(RestoreBackup, { holdsMoney: true, onNotice: () => {}, refresh: () => {}, onClose: () => {} }));
    expect(hintCount(html)).toBe(1);
    const id = /aria-describedby="([^"]+)"[^>]*>Choose the backup file/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html).toContain(`id="${id}">${BACKUP_PRIVACY_HINT}</p>`);
    expect(html.indexOf(BACKUP_PRIVACY_HINT)).toBeLessThan(html.indexOf("Choose the backup file"));
    expect(html).toContain(">Cancel<");
  });

  it("stays visible after the file dialog is cancelled, and opens no restore confirmation", async () => {
    const dom = installMiniDom();
    const pick = vi.fn(async () => ({ ok: false, cancelled: true }));
    const restore = vi.fn();
    dom.window.agenc = { marketBackupPick: pick, marketBackupRestore: restore };
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => { root.render(createElement(RestoreBackup, { holdsMoney: false, onNotice: () => {}, refresh: () => {}, onClose: () => {} })); });
    expect(document.body.textContent).toContain(BACKUP_PRIVACY_HINT);
    await act(async () => { buttonNamed(dom, "Choose the backup file")!.dispatchEvent(new MiniEvent("click")); });
    expect(pick).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain(BACKUP_PRIVACY_HINT);
    expect(document.body.textContent).toContain("Choose the backup file");
    expect(document.body.textContent).not.toContain("Replace what is here");
    expect(restore).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); });
  });

  it("leaves the restore confirmation unchanged once a fictional backup is picked, and shows the hint again after choosing another file", async () => {
    const dom = installMiniDom();
    const pick = vi.fn(async () => ({ ok: true, handle: "fictional-handle", info: INFO }));
    const restore = vi.fn(async () => ({ ok: false, message: "Wrong password." }));
    dom.window.agenc = { marketBackupPick: pick, marketBackupRestore: restore };
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => { root.render(createElement(RestoreBackup, { holdsMoney: true, onNotice: () => {}, refresh: () => {}, onClose: () => {} })); });
    await act(async () => { buttonNamed(dom, "Choose the backup file")!.dispatchEvent(new MiniEvent("click")); });
    const text = document.body.textContent;
    expect(text).toContain("Restoring replaces the balance and the agents on this computer");
    expect(text).toContain("Replace what is here");
    expect(text).toContain("Choose another file");
    expect(text).not.toContain(BACKUP_PRIVACY_HINT);
    expect(restore).not.toHaveBeenCalled();
    const password = document.querySelector("input")!;
    Object.assign(password, { type: "password", value: "fictional password" });
    await act(async () => { password.dispatchEvent(new MiniEvent("input")); });
    await act(async () => { buttonNamed(dom, "Replace what is here")!.dispatchEvent(new MiniEvent("click")); });
    expect(restore).toHaveBeenCalledWith("fictional-handle", "fictional password");
    expect(document.body.textContent).toContain("Wrong password.");
    await act(async () => { buttonNamed(dom, "Choose another file")!.dispatchEvent(new MiniEvent("click")); });
    expect(document.body.textContent).toContain(BACKUP_PRIVACY_HINT);
    expect(document.body.textContent).toContain("Choose the backup file");
    await act(async () => { root.unmount(); });
  });
});
