import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { downloadVerifiedFile, type DownloadProgress, type DownloadResponse } from "../src/main/updateDownload.js";
import { UPDATE_VERIFICATION_ERROR } from "../src/main/updateManifest.js";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "agenc-update-download-"));
  roots.push(root);
  return root;
}

function served(bytes: Uint8Array, options: { status?: number; url?: string; chunk?: number; length?: string | null } = {}): {
  fetcher: (url: string) => Promise<DownloadResponse>; requested: string[]; cancelled: () => boolean;
} {
  const requested: string[] = [];
  let cancelled = false;
  return {
    requested,
    cancelled: () => cancelled,
    fetcher: async (url) => {
      requested.push(url);
      const size = options.chunk ?? 1000;
      let offset = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (offset >= bytes.length) { controller.close(); return; }
          controller.enqueue(bytes.slice(offset, offset + size));
          offset += size;
        },
        cancel() { cancelled = true; },
      });
      const length = options.length === undefined ? String(bytes.length) : options.length;
      return { status: options.status ?? 200, url: options.url ?? url, body,
        headers: { get: (name: string) => (name.toLowerCase() === "content-length" ? length : null) } };
    },
  };
}

const image = new Uint8Array(Array.from({ length: 10_000 }, (_, index) => index % 251));
const digest = createHash("sha512").update(image).digest("base64");

describe("verified update downloads", () => {
  it("saves the file only after its size and SHA-512 match, reporting progress", async () => {
    const root = await folder();
    const destination = join(root, "AgenC-0.1.7-arm64.dmg");
    const { fetcher, requested } = served(image);
    const progress: DownloadProgress[] = [];
    let clock = 0;
    await downloadVerifiedFile({ url: "https://updates.example/AgenC-0.1.7-arm64.dmg", destination, size: image.length, sha512: digest, requireHttps: true },
      fetcher, update => progress.push(update), () => (clock += 300));
    expect(requested).toEqual(["https://updates.example/AgenC-0.1.7-arm64.dmg"]);
    expect(new Uint8Array(await readFile(destination))).toEqual(image);
    expect(await readdir(root)).toEqual(["AgenC-0.1.7-arm64.dmg"]);
    expect(progress.length).toBeGreaterThan(1);
    expect(progress.at(-1)).toMatchObject({ percent: 100, transferred: image.length, total: image.length });
    expect(progress.every(update => update.bytesPerSecond > 0)).toBe(true);
  });

  it.each([
    ["a different digest", { sha512: createHash("sha512").update("other").digest("base64") }, {}],
    ["more bytes than the manifest", { size: image.length - 10 }, { length: null }],
    ["fewer bytes than the manifest", { size: image.length + 10 }, { length: null }],
    ["a declared length that differs", {}, { length: String(image.length + 1) }],
    ["a redirect off HTTPS on a release channel", {}, { url: "http://mirror.example/AgenC-0.1.7-arm64.dmg" }],
  ] as const)("refuses %s as a verification error and leaves nothing behind", async (_label, target, response) => {
    const root = await folder();
    const destination = join(root, "AgenC-0.1.7-arm64.dmg");
    const { fetcher } = served(image, response);
    await expect(downloadVerifiedFile({ url: "https://updates.example/AgenC-0.1.7-arm64.dmg", destination, size: image.length, sha512: digest,
      requireHttps: true, ...target }, fetcher)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(await readdir(root)).toEqual([]);
  });

  it("reports a server error without calling it tampering, and frees the connection", async () => {
    const root = await folder();
    const { fetcher, cancelled } = served(image, { status: 404 });
    const failure = downloadVerifiedFile({ url: "https://updates.example/x.dmg", destination: join(root, "x.dmg"), size: image.length,
      sha512: digest, requireHttps: true }, fetcher);
    await expect(failure).rejects.toThrow("answered 404");
    await expect(failure).rejects.not.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
    expect(cancelled()).toBe(true);
    expect(await readdir(root)).toEqual([]);
  });

  it("allows plain HTTP for a lab channel, and refuses a manifest without a size", async () => {
    const root = await folder();
    const { fetcher } = served(image);
    await downloadVerifiedFile({ url: "http://127.0.0.1:8891/x.dmg", destination: join(root, "x.dmg"), size: image.length, sha512: digest,
      requireHttps: false }, fetcher);
    expect((await readFile(join(root, "x.dmg"))).length).toBe(image.length);
    await expect(downloadVerifiedFile({ url: "http://127.0.0.1:8891/y.dmg", destination: join(root, "y.dmg"), size: 0, sha512: digest,
      requireHttps: false }, fetcher)).rejects.toMatchObject({ code: UPDATE_VERIFICATION_ERROR });
  });
});
