import type { TranscriptSnapshot } from "../../shared/types.js";
import { createSessionProjection, reduceSessionProjection, materializeTranscript } from "./sessionProjection.js";
import type { TranscriptItem } from "./sessionProjection.js";
import { attachedFilesFrom, assistantMarkdownText, mediaPathsFrom, visibleUserMessageFrom } from "./components/Transcript.js";

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

/** Export the same message presentation used by the conversation and copy action. */
export function chatMarkdown(title: string, items: readonly TranscriptItem[]): string {
  const sections = [`# ${title.replace(/[\r\n]+/g, " ")}`];
  for (const item of items) {
    if (item.kind === "user" || item.kind === "assistant") {
      const text = item.kind === "user" ? visibleUserMessageFrom(item.text).text : assistantMarkdownText(item, false);
      const files = new Set([
        ...attachedFilesFrom(item.text), ...mediaPathsFrom(item.text),
        ...(item.kind === "user" ? [...(item.imageAttachments ?? []), ...(item.textAttachments ?? [])] : []),
      ].map(fileName));
      sections.push(`## ${item.kind === "user" ? "User" : "Assistant"}\n\n${text}`);
      for (const name of files) sections.push(`Attachment: ${name}`);
    } else if (item.kind === "tool") {
      sections.push(`Tool: ${item.toolName.replace(/[\r\n]+/g, " ")} (${item.isError ? "error" : item.state})`);
      for (const attachment of item.displayAttachments ?? []) sections.push(`Attachment: ${attachment.title.replace(/[\r\n]+/g, " ")}`);
      for (const path of item.pictures ?? []) sections.push(`Attachment: ${fileName(path)}`);
    } else if (item.kind === "media") {
      for (const path of item.paths) sections.push(`Attachment: ${fileName(path)}`);
    }
  }
  return `${sections.join("\n\n").trimEnd()}\n`;
}


export async function exportSavedChat(
  sessionId: string,
  title: string,
  api: {
    transcript: (id: string) => Promise<TranscriptSnapshot>;
    exportChatMarkdown: (title: string, markdown: string) => Promise<string | null>;
  },
): Promise<string | null> {
  const snapshot = await api.transcript(sessionId);
  if (snapshot.truncated || snapshot.entries.some(entry => entry.textPreview === true)) {
    throw new Error("The full chat is unavailable. Export was stopped to avoid saving an incomplete conversation.");
  }
  const requestId = "markdown-export";
  const started = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId });
  const projection = reduceSessionProjection(started, { type: "hydrate_succeeded", requestId, snapshot });
  return api.exportChatMarkdown(title, chatMarkdown(title, materializeTranscript(projection)));
}
