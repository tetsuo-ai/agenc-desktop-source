import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, expect, it, vi } from "vitest";
import { DisplayAttachment, loadDisplayImage } from "../src/renderer/src/components/DisplayAttachment.js";
import type { DisplayAttachment as Attachment } from "../src/shared/types.js";

beforeAll(() => vi.stubGlobal("window", { agenc: { platform: "darwin" } }));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl9qL0AAAAASUVORK5CYII=", "base64");
const id = createHash("sha256").update(png).digest("hex");
const image: Attachment = { kind: "image", id, digest: id, title: "Sample", mimeType: "image/png", size: png.length };
const bytes = { data: png.toString("base64"), kind: "image" as const, mimeType: "image/png", size: png.length, title: "Sample" };
const render = (sessionId: string) => renderToStaticMarkup(createElement(DisplayAttachment, { attachment: { ...image }, toolName: "Reports", sessionId, onOpenImage: () => {} }));

it("reads an image again after a failed read, then shows the verified image at once on the next mount", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue(bytes);
  await expect(loadDisplayImage({ ...image }, "image-retry", read)).rejects.toThrow("unavailable");
  expect(render("image-retry")).toContain("Loading image");
  const url = await loadDisplayImage({ ...image }, "image-retry", read);
  expect(url).toMatch(/^blob:/u);
  await expect(loadDisplayImage({ ...image }, "image-retry", read)).resolves.toBe(url);
  expect(read).toHaveBeenCalledTimes(2);
  expect(render("image-retry")).toContain(`src="${url}"`);
  expect(render("image-other-session")).toContain("Loading image");
});

it("rejects an image whose bytes do not match its metadata", async () => {
  await expect(loadDisplayImage({ ...image }, "image-size", vi.fn(async () => ({ ...bytes, size: png.length + 1 })))).rejects.toThrow();
  await expect(loadDisplayImage({ ...image }, "image-size", vi.fn(async () => ({ ...bytes, data: Buffer.from("other").toString("base64") })))).rejects.toThrow();
  expect(render("image-size")).toContain("Loading image");
});
