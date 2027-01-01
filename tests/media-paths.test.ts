/**
 * Generated media lands in a folder the user chose, so its path can carry
 * spaces, and agents hand it over as markdown.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  mediaKind,
  mediaPathsFrom,
  stripMediaMarkdown,
  visibleUserMessageFrom,
} from "../src/renderer/src/components/Transcript.js";
import {
  formatComposerContent,
  isVoiceRecordingPath,
  parseVoiceTranscript,
} from "../src/renderer/src/audioNotes.js";

const SPACED = "/home/user/Downloads/my work/.agenc/imagine/imagine-8f0d7dbd.jpg";

describe("mediaPathsFrom", () => {
  it("reads a markdown image whose path has spaces", () => {
    expect(mediaPathsFrom(`![AgenC agent portrait](${SPACED})`)).toEqual([SPACED]);
  });

  it("reads plain markdown links to media too", () => {
    expect(mediaPathsFrom(`[the shot](${SPACED})`)).toEqual([SPACED]);
  });

  it("still reads a bare path with no spaces", () => {
    const bare = "/home/user/Downloads/.agenc/imagine/imagine-1.png";
    expect(mediaPathsFrom(`saved to ${bare} just now`)).toEqual([bare]);
  });

  it("does not mistake the tail of a relative Imagine path for an absolute file", () => {
    expect(mediaPathsFrom("Saved at `.agenc/imagine/image.jpg`.")).toEqual([]);
  });

  it("takes angle-bracketed targets", () => {
    expect(mediaPathsFrom(`![x](<${SPACED}>)`)).toEqual([SPACED]);
  });

  it("ignores links that are not media", () => {
    expect(mediaPathsFrom("[agenc.ag](https://agenc.ag/docs)")).toEqual([]);
  });

  it("dedupes the same file quoted twice", () => {
    expect(mediaPathsFrom(`![a](${SPACED}) and again ![b](${SPACED})`)).toEqual([
      SPACED,
    ]);
  });
});

describe("stripMediaMarkdown", () => {
  it("drops image markdown the strip already renders", () => {
    const text = [
      "Portrait / full body / wide:",
      "",
      `![AgenC agent portrait](${SPACED})`,
      "",
      `![AgenC agent full body](${SPACED})`,
    ].join("\n");
    expect(stripMediaMarkdown(text)).toBe("Portrait / full body / wide:");
  });

  it("leaves ordinary links and text alone", () => {
    const text = "See [agenc.ag](https://agenc.ag) for the docs.";
    expect(stripMediaMarkdown(text)).toBe(text);
  });

  it("keeps a bare path mentioned in prose", () => {
    const text = "I wrote it to /home/user/out.png";
    expect(stripMediaMarkdown(text)).toBe(text);
  });
});

describe("voice recording classification", () => {
  it("treats a recorder webm below recordings as audio", () => {
    const voice = "/Users/tetsuo/Library/Application Support/AgenC/recordings/voice-172468.webm";
    expect(isVoiceRecordingPath(voice)).toBe(true);
    expect(mediaKind(voice)).toBe("audio");
  });

  it("supports Windows recorder paths and case-insensitive folder names", () => {
    const voice = "C:\\Users\\Tetsuo\\AgenC\\Recordings\\voice-take-1.ogg";
    expect(isVoiceRecordingPath(voice)).toBe(true);
    expect(mediaKind(voice)).toBe("audio");
  });

  it("keeps ordinary webm files classified as video", () => {
    expect(mediaKind("/Users/tetsuo/Videos/voice-demo.webm")).toBe("video");
    expect(mediaKind("/Users/tetsuo/recordings/product-demo.webm")).toBe(
      "video",
    );
  });

  it("renders Opus attachments with the audio player", () => {
    expect(mediaKind("/Users/tetsuo/recordings/note.opus")).toBe("audio");
    expect(
      mediaPathsFrom("![voice note](/Users/tetsuo/recordings/note.opus)"),
    ).toEqual(["/Users/tetsuo/recordings/note.opus"]);
  });

  it("allows Opus playback through the local media protocol", () => {
    const main = readFileSync(
      new URL("../src/main/mediaProtocol.ts", import.meta.url),
      "utf8",
    );
    const allowlist = main.match(/const MEDIA_EXTENSIONS\s*=\s*([\s\S]*?);/)?.[1];
    expect(allowlist).toContain("opus");
  });
});

describe("voice transcript presentation", () => {
  it("extracts the canonical block and leaves the typed note", () => {
    expect(
      parseVoiceTranscript(
        "Please answer this.\n\n[voice transcript]\nHola, prueba uno.\n[/voice transcript]",
      ),
    ).toEqual({
      text: "Please answer this.",
      transcripts: ["Hola, prueba uno."],
    });
  });

  it("joins multiple blocks without leaking their markers", () => {
    expect(
      parseVoiceTranscript(
        "[voice transcript]\nfirst\n[/voice transcript]\n\nkeep this\n\n[voice transcript]\nsecond\n[/voice transcript]",
      ),
    ).toEqual({ text: "keep this", transcripts: ["first", "second"] });
  });

  it("produces no ordinary bubble copy for an audio-only attachment", () => {
    const voice = "/Users/tetsuo/AgenC/recordings/voice-1.webm";
    expect(visibleUserMessageFrom(`![attachment](${voice})`)).toEqual({
      text: "",
    });
  });

  it("hides the transcript and its audio markdown from the user bubble", () => {
    const voice = "/Users/tetsuo/AgenC/recordings/voice-2.webm";
    expect(
      visibleUserMessageFrom(
        `[voice transcript]\nspoken words\n[/voice transcript]\n\n![attachment](${voice})`,
      ),
    ).toEqual({ text: "" });
  });

  it("does not leak playback-only prompt guidance into the user bubble", () => {
    const voice = "/Users/tetsuo/AgenC/recordings/voice-3.webm";
    const content = formatComposerContent({
      text: "typed note",
      attachments: [voice],
      voiceNotes: {
        [voice]: {
          path: voice,
          mimeType: "audio/webm",
          durationMs: 1_000,
          status: "ready",
          transcript: "spoken words",
        },
      },
      isImage: () => false,
    });
    expect(visibleUserMessageFrom(content)).toEqual({
      text: "typed note",
    });
    expect(content).toContain(
      "[voice transcript]\nspoken words\n[/voice transcript]",
    );
  });
});

it("keeps Windows drive paths intact in answers and in earlier Imagine turns", async () => {
  const { filePathAt } = await import("../src/renderer/src/filePathLinks.js");
  const { imagineMentions } = await import("../src/main/generatedMedia.js");
  for (const file of ["D:/Ä/.agenc/imagine/a.png", "D:\\Ä\\.agenc\\imagine\\a.png"]) {
    expect(filePathAt(file, 0)).toBe(file);
    expect(mediaPathsFrom(file)).toEqual([file]);
    expect(imagineMentions(file)).toEqual([file]);
  }
});

it("leaves sentence punctuation out of a Windows file link", async () => {
  const { filePathAt } = await import("../src/renderer/src/filePathLinks.js");
  expect(filePathAt("D:/v1.2/plan.txt.", 0)).toBe("D:/v1.2/plan.txt");
});

it("reads Windows file URLs once, with or without Markdown", () => {
  const url = "file:///C:/J%C3%B6rg%20A/picture.png";
  for (const text of [url, "![picture](" + url + ")"]) {
    expect(mediaPathsFrom(text)).toEqual(["C:/Jörg A/picture.png"]);
  }
});
