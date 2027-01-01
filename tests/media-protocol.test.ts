import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mediaFileResponse, mediaHandler, mediaPathFromUrl } from "../src/main/mediaProtocol.js";
import { mediaSrc } from "../src/renderer/src/components/MediaImage.js";

const key = "0123456789abcdef";
afterEach(() => { vi.unstubAllGlobals(); });

describe("agenc-media files", () => {
  it("answers a whole file as it is, an empty one too, and nothing for a folder or a file that is gone", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-media-whole-"));
    try {
      const whole = (path: string) => mediaFileResponse({ headers: new Headers() }, path);
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a]);
      await writeFile(join(root, "a b.png"), picture);
      const shown = await whole(join(root, "a b.png"));
      expect([shown.status, shown.headers.get("content-type"), shown.headers.get("content-length")]).toEqual([200, "image/png", "7"]);
      expect(Buffer.from(await shown.arrayBuffer())).toEqual(picture);
      await writeFile(join(root, "logo.SVG"), "<svg/>");
      expect((await whole(join(root, "logo.SVG"))).headers.get("content-type")).toBe("image/svg+xml");
      await writeFile(join(root, "empty.png"), "");
      const empty = await whole(join(root, "empty.png"));
      expect([empty.status, empty.headers.get("content-length"), (await empty.arrayBuffer()).byteLength]).toEqual([200, "0", 0]);
      await mkdir(join(root, "folder.png"));
      expect((await whole(join(root, "folder.png"))).status).toBe(404);
      expect((await whole(join(root, "gone.png"))).status).toBe(404);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("serves bounded, open-ended, and suffix requests; rejects invalid ranges", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-media-range-"));
    try {
      const file = join(root, "clip.mp4");
      await writeFile(file, "0123456789");
      const request = (range: string) => mediaFileResponse({ headers: new Headers({ Range: range }) }, file);
      const bounded = await request("bytes=2-5");
      expect(bounded.status).toBe(206);
      expect(bounded.headers.get("content-range")).toBe("bytes 2-5/10");
      expect(bounded.headers.get("content-length")).toBe("4");
      expect(bounded.headers.get("content-type")).toBe("video/mp4");
      expect(await bounded.text()).toBe("2345");
      const open = await request("bytes=7-");
      expect(open.headers.get("content-range")).toBe("bytes 7-9/10");
      expect(await open.text()).toBe("789");
      const suffix = await request("bytes=-3");
      expect(suffix.headers.get("content-range")).toBe("bytes 7-9/10");
      expect(await suffix.text()).toBe("789");
      for (const range of ["bytes=10-", "bytes=8-7", "bytes=-0", "bytes=0-1,4-5", "bytes=999999999999999999999-"]) {
        const response = await request(range);
        expect(response.status).toBe(416);
        expect(response.headers.get("content-range")).toBe("bytes */10");
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe("agenc-media addresses", () => {
  it("name a file only with the window's own key", () => {
    vi.stubGlobal("window", { agenc: { mediaKey: key } });
    const address = mediaSrc("/work/a b.png");
    expect(address).toBe(`agenc-media://${key}/%2Fwork%2Fa%20b.png`);
    expect(mediaPathFromUrl(address, key)).toBe("/work/a b.png");
    expect(mediaPathFromUrl(`${address}?take=2`, key)).toBe("/work/a b.png");
    expect(mediaPathFromUrl(address, "another")).toBeNull();
    expect(mediaPathFromUrl("agenc-media://%2Fwork%2Fa.png", key)).toBeNull();
    expect(mediaPathFromUrl("agenc-media:///%2Fwork%2Fa.png", "")).toBeNull();
    // A page without the preload has no key, and so an address that names nothing.
    vi.stubGlobal("window", { agenc: new Proxy({}, { get: () => () => {} }) });
    expect(mediaPathFromUrl(mediaSrc("/work/a.png"), key)).toBeNull();
  });
  it("reject traversal, a name that is no media file, and text that does not decode", () => {
    for (const path of ["%2E%2E%2Fclip.mp4", "%2Ftmp%2F%2E%2E%2Fclip.mp4", "%2Ftmp%2F.%2Fclip.mp4", "%2Fetc%2Fpasswd", "%2Ftmp%2Fa.png%00.txt", "%2Ftmp%2Fa%00.png", "clip.png", "%ZZ.png", ""]) {
      expect(mediaPathFromUrl(`agenc-media://${key}/${path}`, key), path).toBeNull();
    }
  });
});

describe("the media handler", () => {
  it("answers only what the rule for files finds, by its real path, and a plugin logo by its id", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-media-handler-"));
    try {
      await writeFile(join(root, "real.png"), "a picture");
      await writeFile(join(root, "logo.svg"), "a logo");
      const find = vi.fn(async (path: unknown) => path === "/work/link.png" ? join(root, "real.png") : null);
      const answer = mediaHandler(key, { find }, (id) => id === "abc" ? join(root, "logo.svg") : undefined);
      const ask = async (url: string) => { const got = await answer({ url, headers: new Headers() }); return `${got.status} ${await got.text()}`; };
      expect(await ask(`agenc-media://${key}/%2Fwork%2Flink.png?take=1`)).toBe("200 a picture");
      expect(await ask(`agenc-media://${key}/%2Fwork%2Fother.png`)).toBe("403 unsupported media path");
      expect(await ask("agenc-media://%2Fwork%2Flink.png")).toBe("403 unsupported media path");
      expect(find.mock.calls.map(([path]) => path)).toEqual(["/work/link.png", "/work/other.png", null]);
      expect(await ask("agenc-media://plugin-logo/abc?x")).toBe("200 a logo");
      expect(await ask("agenc-media://plugin-logo/%ZZ")).toBe("403 unknown plugin logo");
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

it("round trips local Windows media through the keyed address and refuses other namespaces", () => {
  vi.stubGlobal("window", { agenc: { mediaKey: key } });
  for (const file of ["C:\\Jörg A\\a #1.png", "D:/a.webm", "\\\\?\\D:\\pics\\image.jpg"]) {
    expect(mediaPathFromUrl(mediaSrc(file), key, "win32")).toBe(file);
    expect(mediaPathFromUrl(mediaSrc(file), "wrong", "win32")).toBeNull();
    expect(mediaPathFromUrl(mediaSrc(file), key, "linux")).toBeNull();
  }
  for (const file of ["C:clip.mp4", "D:\\pics\\..\\a.png", "D:/pics/..\\a.png", "D:/a:clip.png",
    "\\\\server\\a.png", "\\\\.\\pipe\\a.png", "\\\\?\\UNC\\server\\a.png", "file:///C:/a.png"]) {
    expect(mediaPathFromUrl(mediaSrc(file), key, "win32")).toBeNull();
  }
});
