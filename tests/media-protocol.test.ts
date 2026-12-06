import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mediaFileResponse, mediaPathFromUrl } from "../src/main/mediaProtocol.js";

describe("agenc-media byte ranges", () => {
  it("serves bounded, open-ended, and suffix requests; rejects invalid ranges and traversal", async () => {
    const root = await mkdtemp(join(tmpdir(), "agenc-media-range-"));
    const file = join(root, "clip.mp4");
    await writeFile(file, "0123456789");
    const fetchWhole = async () => { throw new Error("range unexpectedly fetched whole file"); };
    const request = (range: string, url = `agenc-media://${encodeURIComponent(file)}`) =>
      mediaFileResponse({ url, headers: new Headers({ Range: range }) }, fetchWhole);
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
    expect(mediaPathFromUrl("agenc-media://%2E%2E%2Fclip.mp4")).toBeNull();
    expect((await request("bytes=0-1", "agenc-media://%2E%2E%2Fclip.mp4")).status).toBe(403);
    expect(mediaPathFromUrl("agenc-media:///tmp/%2E%2E/clip.mp4")).toBeNull();
  });
});
