import { describe, expect, it, vi } from "vitest";
import { dialog, type BrowserWindow } from "electron";
import { writeFile } from "node:fs/promises";
vi.mock("electron", () => ({ dialog: { showSaveDialog: vi.fn() } }));
vi.mock("node:fs/promises", () => ({ writeFile: vi.fn() }));
import { chatExportName, saveChatMarkdown } from "./chatExport.js";

const owner = {} as BrowserWindow;
describe("native chat export", () => {
  it("uses a safe dated Markdown filename", () => {
    expect(chatExportName('A:/chat?', new Date("2026-12-11T20:00:00Z"))).toBe("A__chat_-2026-12-11.md");
  });
  it("writes UTF-8 only to the path selected by the person", async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "chosen.md" });
    expect(await saveChatMarkdown(owner, "Example", "# Résumé\n")).toBe("chosen.md");
    expect(writeFile).toHaveBeenCalledExactlyOnceWith("chosen.md", "# Résumé\n", "utf8");
  });
  it("writes nothing when the save dialog is canceled", async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: true, filePath: "ignored.md" });
    expect(await saveChatMarkdown(owner, "Example", "text")).toBeNull();
    expect(writeFile).not.toHaveBeenCalled();
  });
  it("reports disk failures so the menu can show the error", async () => {
    vi.mocked(dialog.showSaveDialog).mockResolvedValue({ canceled: false, filePath: "chosen.md" });
    vi.mocked(writeFile).mockRejectedValueOnce(new Error("disk full"));
    await expect(saveChatMarkdown(owner, "Example", "text")).rejects.toThrow("disk full");
  });
});
