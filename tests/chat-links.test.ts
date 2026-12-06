/**
 * With the chat look, links and files the chat shows open inside Desktop (product decision, 2026-11-18): an https
 * page in Desktop's own browser pane, a file in a new tab of that pane after the main process checked
 * it. Nothing a chat shows reaches the system's browser, Finder or another app; an address that is
 * not https stays text.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isWebPage, openFileInDesktop, openWebPageInDesktop } from "../src/renderer/src/chatLinks.js";
import { Markdown, TimelineAnswerContext } from "../src/renderer/src/components/Markdown.js";
import { chatFileToShow, isTextToShow, readTextToShow, TEXT_TO_SHOW_BYTES } from "../src/main/generatedMedia.js";

function stubDesktop() {
  const agenc = {
    timeline: true,
    browserShow: vi.fn(async () => {}),
    browserNewTab: vi.fn(async () => "tab-1"),
    browserOpenChatFile: vi.fn(async () => true),
    openExternal: vi.fn(async () => {}),
  };
  vi.stubGlobal("window", { agenc });
  return agenc;
}

function answer(text: string, timeline = true): string {
  const markdown = createElement(Markdown, { text, onFileClick: () => {} });
  return renderToStaticMarkup(timeline ? createElement(TimelineAnswerContext.Provider, { value: true }, markdown) : markdown);
}

afterEach(() => vi.unstubAllGlobals());

describe("a link in the chat", () => {
  it("opens only an https page, in a new tab of Desktop's pane", () => {
    const agenc = stubDesktop();
    expect(openWebPageInDesktop("https://agenc.ag/bench")).toBe(true);
    expect(agenc.browserShow).toHaveBeenCalledWith(true);
    expect(agenc.browserNewTab).toHaveBeenCalledWith("https://agenc.ag/bench");
    for (const address of ["http://127.0.0.1:8080/admin", "mailto:someone@example.org", "file:///etc/hosts", "/etc/hosts",
      "javascript:alert(1)", "https://agenc.ag/a b", "#section"]) {
      expect(isWebPage(address), address).toBe(false);
      expect(openWebPageInDesktop(address), address).toBe(false);
    }
    expect(agenc.browserNewTab).toHaveBeenCalledTimes(1);
    expect(agenc.openExternal).not.toHaveBeenCalled();
  });

  it("is drawn without a new-window target with the look, so the system's browser never gets it", () => {
    stubDesktop();
    const html = answer("See [the bench](https://agenc.ag/bench) and https://agenc.ag/runs/42 for the numbers.");
    expect(html).toContain('<a href="https://agenc.ag/bench">the bench</a>');
    expect(html).toContain('<a href="https://agenc.ag/runs/42" title="https://agenc.ag/runs/42">agenc.ag/runs/42</a>');
    expect(html).not.toContain("_blank");
  });

  it("stays text when it is not https, with where it points in view", () => {
    stubDesktop();
    const html = answer("Open [the dev server](http://localhost:5173), write to [me](mailto:me@example.org) or try http://127.0.0.1:8080/admin.");
    expect(html).not.toContain("<a ");
    expect(html).toContain("the dev server");
    expect(html).toContain("(http://localhost:5173)");
    expect(html).toContain("write to me");
    expect(html).toContain("http://127.0.0.1:8080/admin");
  });

  it("keeps its old markup outside the chat look", () => {
    stubDesktop();
    expect(answer("See [the bench](https://agenc.ag/bench) or http://localhost:5173.", false))
      .toContain('<a href="https://agenc.ag/bench" target="_blank" rel="noreferrer noopener">the bench</a>');
    vi.unstubAllGlobals();
    expect(answer("Open http://localhost:5173.")).toContain('target="_blank"');
  });
});

describe("a file the chat shows", () => {
  it("asks the main process to open it in the pane, with the chat's folder when an answer named it", () => {
    const agenc = stubDesktop();
    openFileInDesktop("/w/src/router.ts", "/w");
    openFileInDesktop("/Users/me/notes/spec.md");
    expect(agenc.browserOpenChatFile.mock.calls).toEqual([["/w/src/router.ts", "/w"], ["/Users/me/notes/spec.md", undefined]]);
    expect(agenc.openExternal).not.toHaveBeenCalled();
  });

  it("opens only an existing file: inside the chat's folder for an answer's link, any absolute one the person attached", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "chat-file-")));
    const project = join(root, "project");
    mkdirSync(join(project, "src"), { recursive: true });
    writeFileSync(join(project, "src", "router.ts"), "export {};\n");
    writeFileSync(join(root, "secret.txt"), "private\n");
    symlinkSync(join(root, "secret.txt"), join(project, "escape.txt"));
    expect(await chatFileToShow("src/router.ts", project)).toBe(join(project, "src", "router.ts"));
    expect(await chatFileToShow(join(project, "src", "router.ts"), project)).toBe(join(project, "src", "router.ts"));
    // An answer's link never leaves the chat's folder, through a path or a link.
    expect(await chatFileToShow(join(root, "secret.txt"), project)).toBeNull();
    expect(await chatFileToShow("../secret.txt", project)).toBeNull();
    expect(await chatFileToShow("escape.txt", project)).toBeNull();
    expect(await chatFileToShow("src", project)).toBeNull();
    expect(await chatFileToShow("missing.ts", project)).toBeNull();
    // The person's own attachment: an absolute path to an existing file.
    expect(await chatFileToShow(join(root, "secret.txt"), undefined)).toBe(join(root, "secret.txt"));
    expect(await chatFileToShow("secret.txt", undefined)).toBeNull();
    expect(await chatFileToShow(project, undefined)).toBeNull();
    expect(await chatFileToShow(42, undefined)).toBeNull();
    expect(await chatFileToShow("src/router.ts", 7)).toBeNull();
    expect(await chatFileToShow("a\0b", project)).toBeNull();
  });
});

describe("a text file Chromium would save instead of showing", () => {
  it("includes the measured downloads and leaves natively displayed files to Chromium", () => {
    for (const name of ["deploy.yaml", "ci.YML", "rows.csv", "rows.tsv", "Cargo.toml"]) expect(isTextToShow(name), name).toBe(true);
    for (const ext of ["sh", "fish", "csh", "ps1", "bat", "sql", "desktop", "rb", "pl", "php", "srt"]) {
      expect(isTextToShow(`file.${ext}`), ext).toBe(process.platform === "linux");
      expect(isTextToShow(`file.${ext.toUpperCase()}`), ext).toBe(false);
    }
    for (const name of ["build.log", "settings.ini", "app.conf", "app.cfg", ".env", "app.env", "app.properties",
      "readme.md", "deps.lock", "README", "Makefile", "LICENSE", "run.Sh", "dir.sh/file.txt"]) {
      expect(isTextToShow(name), name).toBe(false);
    }
    for (const name of ["notes.txt", "page.html", "data.json", "router.ts", "logo.png", "report.pdf", "yaml", "a.yaml.png"]) {
      expect(isTextToShow(name), name).toBe(false);
    }
  });

  it("is read as text: never through a link put in its place, never a pipe, a folder or a binary, and only its first 2 MB", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "chat-text-")));
    writeFileSync(join(root, "deploy.yaml"), "name: demo\n<script>document.title = 'ran'</script>\n");
    expect(await readTextToShow(join(root, "deploy.yaml"))).toBe("name: demo\n<script>document.title = 'ran'</script>\n");
    writeFileSync(join(root, "secret.txt"), "private\n");
    symlinkSync(join(root, "secret.txt"), join(root, "swapped.yaml"));
    expect(await readTextToShow(join(root, "swapped.yaml"))).toBeNull();
    mkdirSync(join(root, "folder.yaml"));
    expect(await readTextToShow(join(root, "folder.yaml"))).toBeNull();
    execFileSync("mkfifo", [join(root, "pipe.csv")]);
    expect(await readTextToShow(join(root, "pipe.csv"))).toBeNull();
    writeFileSync(join(root, "binary.csv"), Buffer.from([0x61, 0x2c, 0x00, 0x62]));
    expect(await readTextToShow(join(root, "binary.csv"))).toBeNull();
    writeFileSync(join(root, "late-nul.csv"), "a,b\n".repeat(4096) + "\0");
    expect(await readTextToShow(join(root, "late-nul.csv"))).toBeNull();
    writeFileSync(join(root, "large.csv"), "a,b\n".repeat(TEXT_TO_SHOW_BYTES / 2));
    const large = await readTextToShow(join(root, "large.csv"));
    expect(large).toBe("a,b\n".repeat(TEXT_TO_SHOW_BYTES / 4) + "\n…");
    expect(await readTextToShow(join(root, "missing.csv"))).toBeNull();
  });
});
