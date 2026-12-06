import { readFileSync } from "node:fs";
import { mkdtemp, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
  MAX_NATIVE_IMAGE_SOURCE_BYTES,
  MAX_NATIVE_IMAGE_ATTACHMENTS,
  imageMimeTypeForPath,
  nativeImageMessageContent,
  nativeImagePromptText,
  nativePromptDisplayUserMessage,
  parsePromptImageAttachments,
  readApprovedImageDataUrl,
} from "../src/main/prompt-attachments.js";
import { imageAttachmentPathsFromContent } from "../src/renderer/src/audioNotes.js";
import {
  imagePathFallbackPromptText,
  nativeImageCandidates,
  nativeImageDelivery,
  nativeImageProviderRejection,
  nativeImageTransportHint,
  nativeImageSourceBytes,
  nativeImagesForModel,
  providerAcceptsNativeImagePath,
  providerAcceptsNativeImageSourceBytes,
  ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
} from "../src/shared/promptAttachments.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("native image prompt transport", () => {
  it("sends user prose plus native image_url blocks without leaking paths", () => {
    const robot = "/Users/test/My Images/robot.webp";
    const frog = "/Users/test/frog.png";
    const visible = [
      "What is in these images?",
      "",
      `![attachment](${robot})`,
      "",
      `![attachment](${frog})`,
    ].join("\n");

    expect(
      nativeImageMessageContent(visible, [
        { path: robot, dataUrl: "data:image/webp;base64,cm9ib3Q=" },
        { path: frog, dataUrl: "data:image/png;base64,ZnJvZw==" },
      ]),
    ).toEqual([
      { type: "text", text: "What is in these images?" },
      {
        type: "image_url",
        image_url: { url: "data:image/webp;base64,cm9ib3Q=" },
      },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,ZnJvZw==" },
      },
    ]);
  });

  it("preserves ordinary non-image prompts byte-for-byte", () => {
    const content = "Review this file:\n\nAttached file: /tmp/design.pdf";
    expect(nativeImageMessageContent(content, [])).toBe(content);
  });

  it("rejects malformed attachment lists at the IPC parsing boundary", () => {
    expect(parsePromptImageAttachments(undefined)).toEqual([]);
    expect(parsePromptImageAttachments(["/tmp/a.png", "/tmp/a.png"])).toEqual([
      "/tmp/a.png",
    ]);
    expect(() => parsePromptImageAttachments("/tmp/a.png")).toThrow("array");
    expect(() => parsePromptImageAttachments(["/tmp/a.png", ""])).toThrow(
      "nonempty string",
    );
    expect(() => parsePromptImageAttachments(["/tmp/a.png", 7])).toThrow(
      "nonempty string",
    );
  });

  it("rejects aggregate multi-image overflow even when each image fits", () => {
    const oneImageBytes = Math.floor(MAX_NATIVE_IMAGE_PAYLOAD_BYTES * 0.6);
    const first = `data:image/png;base64,${"a".repeat(oneImageBytes)}`;
    const second = `data:image/png;base64,${"b".repeat(oneImageBytes)}`;
    expect(Buffer.byteLength(first)).toBeLessThan(MAX_NATIVE_IMAGE_PAYLOAD_BYTES);
    expect(Buffer.byteLength(second)).toBeLessThan(MAX_NATIVE_IMAGE_PAYLOAD_BYTES);
    expect(() =>
      nativeImageMessageContent("compare", [
        { path: "/tmp/a.png", dataUrl: first },
        { path: "/tmp/b.png", dataUrl: second },
      ]),
    ).toThrow("message payload limit");
  });

  it("supports image-only turns and paths containing parentheses", () => {
    const path = "/tmp/screenshots/design (final).png";
    const content = `![attachment](${path})`;
    expect(nativeImagePromptText(content, [path])).toBe("");
    expect(
      nativeImageMessageContent(content, [
        { path, dataUrl: "data:image/png;base64,eA==" },
      ]),
    ).toEqual([
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,eA==" },
      },
    ]);
  });

  it("reads only the approved inode and emits the correct data URL", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-image-prompt-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "pixel.png");
    await writeFile(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const info = await stat(path);

    await expect(
      readApprovedImageDataUrl(path, { dev: info.dev, ino: info.ino }),
    ).resolves.toBe("data:image/png;base64,iVBORw==");
    await expect(
      readApprovedImageDataUrl(path, { dev: info.dev, ino: info.ino + 1 }),
    ).rejects.toThrow("changed before sending");
  });

  it("maps every image format accepted by the composer", () => {
    expect(imageMimeTypeForPath("a.jpg")).toBe("image/jpeg");
    expect(imageMimeTypeForPath("a.JPEG")).toBe("image/jpeg");
    expect(imageMimeTypeForPath("a.webp")).toBe("image/webp");
    expect(() => imageMimeTypeForPath("a.gif")).toThrow("Unsupported");
    expect(() => imageMimeTypeForPath("a.svg")).toThrow("Unsupported");
    expect(() => imageMimeTypeForPath("a.avif")).toThrow("Unsupported");
    expect(() => imageMimeTypeForPath("a.pdf")).toThrow("Unsupported");
  });

  it("enforces the safe pre-encoding source limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-image-limit-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "oversize.png");
    await writeFile(path, Buffer.from([0x89]));
    await truncate(path, MAX_NATIVE_IMAGE_SOURCE_BYTES + 1);
    const info = await stat(path);

    await expect(
      readApprovedImageDataUrl(path, { dev: info.dev, ino: info.ino }),
    ).rejects.toThrow("7 MB source limit");
  });

  it("gives blind models only a path fallback and no native images", () => {
    const image = "/tmp/robot.png";
    const visible = `Describe this\n\n![attachment](${image})`;
    expect(nativeImagesForModel([image], false)).toEqual([]);
    expect(nativeImagesForModel([image], null)).toEqual([]);
    expect(nativeImagesForModel([image], undefined)).toEqual([]);
    expect(nativeImagesForModel([image], true)).toEqual([image]);
    expect(imagePathFallbackPromptText(visible, [image])).toBe(
      `Describe this\n\nAttached file: ${image}`,
    );
    expect(
      nativeImageSourceBytes([image, "/tmp/second.webp"], {
        [image]: 100,
        "/tmp/second.webp": 250,
      }),
    ).toBe(350);
  });

  it("sends Cerebras only PNG/JPEG pixels and explains the WebP fallback", () => {
    const png = "/tmp/screenshot.png";
    const jpeg = "/tmp/photo.JPEG";
    const webp = "/tmp/render.webp";

    expect(providerAcceptsNativeImagePath(png, "cerebras")).toBe(true);
    expect(providerAcceptsNativeImagePath(jpeg, "CEREBRAS")).toBe(true);
    expect(providerAcceptsNativeImagePath(webp, "cerebras")).toBe(false);
    expect(providerAcceptsNativeImagePath(webp, "openai")).toBe(true);
    expect(
      nativeImagesForModel([png, jpeg, webp], true, "cerebras"),
    ).toEqual([png, jpeg]);
    expect(nativeImagesForModel([webp], true, "openai")).toEqual([webp]);

    const visible = [
      "Compare these",
      "",
      `![attachment](${png})`,
      "",
      `![attachment](${webp})`,
    ].join("\n");
    expect(nativeImageDelivery(visible, [png, webp], true, "cerebras")).toEqual(
      {
        content: [
          "Compare these",
          "",
          `![attachment](${png})`,
          "",
          `Attached file: ${webp}`,
        ].join("\n"),
        imageAttachments: [png],
      },
    );
    expect(nativeImageTransportHint([webp], true, "cerebras")).toContain(
      "PNG or JPEG only",
    );
    expect(nativeImageTransportHint([png], true, "cerebras")).toBeNull();
  });

  it("keeps the global eight-image cap for paid Cerebras accounts", () => {
    const images = Array.from(
      { length: MAX_NATIVE_IMAGE_ATTACHMENTS },
      (_, index) => `/tmp/image-${index}.png`,
    );
    expect(MAX_NATIVE_IMAGE_ATTACHMENTS).toBe(8);
    expect(nativeImagesForModel(images, true, "cerebras")).toHaveLength(8);
  });

  it("admits only sub-5-MiB PNG/JPEG for Z.AI's multimodal GLM 5.3 Flash", async () => {
    const { catalogVision } = await import(
      "../src/renderer/src/modelCatalog.js"
    );
    const png = "/tmp/ui-reference.png";
    const webp = "/tmp/ui-reference.webp";

    expect(
      nativeImagesForModel(
        [png],
        catalogVision("glm-5.3", "zai"),
        "zai",
      ),
    ).toEqual([]);
    expect(
      nativeImagesForModel(
        [png, webp],
        catalogVision("glm-5.3-flash", "zai"),
        "zai",
      ),
    ).toEqual([png]);
    expect(
      nativeImagesForModel(
        [png, webp],
        catalogVision("glm-5.3-flash", "zai-coding-plan"),
        "zai-coding-plan",
      ),
    ).toEqual([png]);
    expect(providerAcceptsNativeImagePath(webp, "zai")).toBe(false);
    expect(providerAcceptsNativeImagePath(png, "zai")).toBe(true);
    expect(providerAcceptsNativeImagePath(webp, "zai-coding-plan")).toBe(
      false,
    );
    expect(providerAcceptsNativeImagePath(png, "zai-coding-plan")).toBe(true);
    expect(
      providerAcceptsNativeImageSourceBytes(
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES - 1,
        "zai",
      ),
    ).toBe(true);
    expect(
      providerAcceptsNativeImageSourceBytes(
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
        "zai",
      ),
    ).toBe(false);
    expect(
      providerAcceptsNativeImageSourceBytes(
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
        "zai-coding-plan",
      ),
    ).toBe(false);
    expect(
      nativeImageTransportHint([webp], true, "zai", {
        [webp]: 1024,
      }),
    ).toContain("PNG or JPEG only");
    expect(
      nativeImageTransportHint([png], true, "zai", {
        [png]: ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
      }),
    ).toContain("smaller than 5 MiB");
    expect(nativeImageProviderRejection(webp, 1024, "zai")).toContain(
      "PNG or JPEG only",
    );
    expect(
      nativeImageProviderRejection(
        png,
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
        "zai",
      ),
    ).toContain("smaller than 5 MiB");
    expect(
      nativeImageProviderRejection(
        png,
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
        "zai-coding-plan",
      ),
    ).toContain("smaller than 5 MiB");
    expect(
      nativeImageProviderRejection(
        png,
        ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES,
        "openai",
      ),
    ).toBeNull();

    const directory = await mkdtemp(join(tmpdir(), "agenc-zai-image-limit-"));
    temporaryDirectories.push(directory);
    const exactLimit = join(directory, "exact-limit.png");
    await writeFile(exactLimit, Buffer.from([0x89]));
    await truncate(exactLimit, ZAI_MAX_NATIVE_IMAGE_SOURCE_BYTES);
    const exactLimitInfo = await stat(exactLimit);
    await expect(
      readApprovedImageDataUrl(
        exactLimit,
        { dev: exactLimitInfo.dev, ino: exactLimitInfo.ino },
        MAX_NATIVE_IMAGE_PAYLOAD_BYTES,
        "zai",
      ),
    ).rejects.toThrow("smaller than 5 MiB");
  });

  it("sizes every candidate before a later model switch can promote it", () => {
    const webp = "/tmp/queued.webp";
    const candidates = nativeImageCandidates([webp]);
    expect(
      nativeImageSourceBytes(candidates, {
        [webp]: MAX_NATIVE_IMAGE_SOURCE_BYTES + 1,
      }),
    ).toBeGreaterThan(MAX_NATIVE_IMAGE_SOURCE_BYTES);

    const composer = readFileSync(
      new URL("../src/renderer/src/components/Composer.tsx", import.meta.url),
      "utf8",
    );
    expect(composer).toContain(
      "const imageCandidates = nativeImageCandidates(nextAttachmentPaths)",
    );
    expect(composer).toContain(
      "nativeImageSourceBytes(imageCandidates, nextSizes)",
    );
    expect(composer).toContain(
      "nativeImageSourceBytes(\n        imageAttachments,",
    );
  });

  it("persists the exact visible prompt beside native transport blocks", () => {
    const visible = "Compare these\n\n![attachment](/tmp/robot.png)";
    const native = nativeImageMessageContent(visible, [
      { path: "/tmp/robot.png", dataUrl: "data:image/png;base64,eA==" },
    ]);
    expect(nativePromptDisplayUserMessage(native, visible)).toBe(visible);
    expect(nativePromptDisplayUserMessage("ordinary", "ordinary")).toBeUndefined();

    const daemon = readFileSync(
      new URL("../src/main/daemon.ts", import.meta.url),
      "utf8",
    );
    expect(daemon).toContain("displayUserMessage: turn.displayUserMessage");
  });

  it("routes browser-injected screenshots through fileInfo approval", () => {
    const composer = readFileSync(
      new URL("../src/renderer/src/components/Composer.tsx", import.meta.url),
      "utf8",
    );
    const injection = composer.match(
      /Browser annotation screenshots[\s\S]*?eslint-disable-next-line react-hooks\/exhaustive-deps/,
    )?.[0];
    expect(injection).toContain("await addAttachment(inject.image)");
    expect(injection).not.toContain("updateAttachments(");
  });

  it("recovers image paths for retry, including spaces and parentheses", () => {
    const first = "/tmp/My Images/robot (final).png";
    const second = "/tmp/frog.webp";
    expect(
      imageAttachmentPathsFromContent(
        `Please compare\n\n![attachment](${first})\n\nAttached file: ${second}`,
      ),
    ).toEqual([first, second]);
  });

  it("does not recover unsupported native formats for retry", () => {
    expect(
      imageAttachmentPathsFromContent(
        "![attachment](/tmp/animated.gif)\n\n![attachment](/tmp/vector.svg)",
      ),
    ).toEqual([]);
  });
});
