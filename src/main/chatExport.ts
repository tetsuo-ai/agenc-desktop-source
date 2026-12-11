import { dialog, type BrowserWindow } from "electron";
import { writeFile } from "node:fs/promises";

export function chatExportName(title: string, date = new Date()): string {
  const name = title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "").slice(0, 120) || "Chat";
  return `${name}-${date.toISOString().slice(0, 10)}.md`;
}

/** The renderer supplies content, while only the native dialog chooses a path. */
export async function saveChatMarkdown(owner: BrowserWindow, title: string, markdown: string): Promise<string | null> {
  if (typeof title !== "string" || typeof markdown !== "string") throw new Error("Invalid chat export");
  const choice = await dialog.showSaveDialog(owner, {
    title: "Export as Markdown",
    defaultPath: chatExportName(title),
    filters: [{ name: "Markdown", extensions: ["md"] }],
  });
  if (choice.canceled || choice.filePath === undefined) return null;
  await writeFile(choice.filePath, markdown, "utf8");
  return choice.filePath;
}
