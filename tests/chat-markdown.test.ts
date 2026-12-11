import { describe, expect, it, vi } from "vitest";
import { chatMarkdown, exportSavedChat } from "../src/renderer/src/chatMarkdown.js";
import { createSessionProjection, reduceSessionProjection, materializeTranscript } from "../src/renderer/src/sessionProjection.js";

describe("chat Markdown", () => {
  it("loads an unopened chat by id and sends its converted content to the save bridge", async () => {
    const api = {
      transcript: vi.fn().mockResolvedValue({ schemaVersion: 1, sessionId: "example", entries: [{ id: "1", role: "user", text: "Hello" }] }),
      exportChatMarkdown: vi.fn().mockResolvedValue("chosen.md"),
    };
    expect(await exportSavedChat("example", "Example", api)).toBe("chosen.md");
    expect(api.transcript).toHaveBeenCalledWith("example");
    expect(api.exportChatMarkdown).toHaveBeenCalledWith("Example", "# Example\n\n## User\n\nHello\n");
  });

  it("refuses incomplete history before opening the save dialog", async () => {
    const api = {
      transcript: vi.fn().mockResolvedValue({ schemaVersion: 1, sessionId: "example", truncated: true, entries: [] }),
      exportChatMarkdown: vi.fn(),
    };
    await expect(exportSavedChat("example", "Example", api)).rejects.toThrow("full chat is unavailable");
    expect(api.exportChatMarkdown).not.toHaveBeenCalled();
  });
  it("keeps message and tool order, Markdown, Unicode and attachment names", () => {
    const result = chatMarkdown("Example chat", [
      { kind: "user", id: "1", text: "Read this\nAttached file: /tmp/example.txt", imageAttachments: ["/tmp/photo.png"] },
      { kind: "tool", id: "2", requestId: "call", toolName: "read_file", state: "done", output: "private tool payload" },
      { kind: "assistant", id: "3", text: "**Résumé**\n\n```ts\nconst answer = 42;\n```" },
      { kind: "media", id: "4", paths: ["C:\\example\\chart.png"] },
    ]);
    expect(result).toBe("# Example chat\n\n## User\n\nRead this\n\nAttachment: example.txt\n\nAttachment: photo.png\n\nTool: read_file (done)\n\n## Assistant\n\n**Résumé**\n\n```ts\nconst answer = 42;\n```\n\nAttachment: chart.png\n");
    expect(result).not.toContain("private tool payload");
  });

  it("exports a saved chat through the same projection used for display", () => {
    const requestId = "export";
    const started = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId });
    const projection = reduceSessionProjection(started, { type: "hydrate_succeeded", requestId, snapshot: {
      schemaVersion: 1, sessionId: "example", entries: [
        { id: "1", role: "user", text: "Hello" },
        { id: "2", role: "assistant", text: "Hi there" },
      ],
    } });
    expect(chatMarkdown("Saved chat", materializeTranscript(projection))).toBe("# Saved chat\n\n## User\n\nHello\n\n## Assistant\n\nHi there\n");
  });

  it("handles empty chats and keeps attachment paths out of the export", () => {
    expect(chatMarkdown("Empty", [])).toBe("# Empty\n");
    expect(chatMarkdown("Files", [{ kind: "user", id: "1", text: "", textAttachments: ["C:\\private\\report.csv"] }])).toContain("Attachment: report.csv");
  });
});
