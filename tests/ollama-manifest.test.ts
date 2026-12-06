/**
 * Reading a model's real download size from the Ollama registry.
 *
 * The manifest below is the real one for deepseek-r1:7b, fetched from
 * registry.ollama.ai on 2026-09-23. The picker showed that model as a
 * "3.5 GB download"; the registry serves 4.68 GB.
 */
import { describe, expect, it } from "vitest";

import { manifestUrl, readModelDownload } from "../src/main/ollamaManifest.js";

const DEEPSEEK_R1_7B = {
  schemaVersion: 2,
  mediaType: "application/vnd.docker.distribution.manifest.v2+json",
  config: {
    mediaType: "application/vnd.docker.container.image.v1+json",
    digest: "sha256:40fb844194b25e429204e5163fb379ab462978a262b86aadd73d8944445c09fd",
    size: 487,
  },
  layers: [
    { mediaType: "application/vnd.ollama.image.model", digest: "sha256:96c415656d377afbff962f6cdb2394ab092ccbcbaab4b82525bc4ca800fe8a49", size: 4683073184 },
    { mediaType: "application/vnd.ollama.image.template", digest: "sha256:c5ad996bda6eed4df6e3b605a9869647624851ac248209d22fd5e2c0cc1121d3", size: 556 },
    { mediaType: "application/vnd.ollama.image.license", digest: "sha256:6e4c38e1172f42fdbff13edf9a7a017679fb82b0fde415a3e8b3c31c6ed4a4e4", size: 1065 },
    { mediaType: "application/vnd.ollama.image.params", digest: "sha256:f4d24e9138dd4603380add165d2b0d970bef471fac194b436ebd50e6147c6588", size: 148 },
  ],
};

function serving(body: unknown, status = 200, seen: { url?: string; accept?: string | null } = {}): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    seen.url = url;
    seen.accept = new Headers(init.headers).get("accept");
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

describe("where a model's manifest lives", () => {
  it("addresses library models, tags and namespaces the way ollama pull does", () => {
    expect(manifestUrl("deepseek-r1:7b")).toBe("https://registry.ollama.ai/v2/library/deepseek-r1/manifests/7b");
    expect(manifestUrl("llama3.2")).toBe("https://registry.ollama.ai/v2/library/llama3.2/manifests/latest");
    expect(manifestUrl("qwen2.5:3b-instruct-q6_K")).toBe(
      "https://registry.ollama.ai/v2/library/qwen2.5/manifests/3b-instruct-q6_K",
    );
    expect(manifestUrl("someone/model:tag")).toBe("https://registry.ollama.ai/v2/someone/model/manifests/tag");
  });

  it("refuses anything that is not a model name", () => {
    for (const bad of ["", ":7b", "../../etc:x", "a/b/c:d", "model:tag?x=1", "model:tag/../x", "hf.co/x/y:q4"]) {
      expect(manifestUrl(bad), bad).toBeNull();
    }
  });
});

describe("reading the download", () => {
  it("sums every layer, and keeps the weights apart", async () => {
    const seen: { url?: string; accept?: string | null } = {};
    const download = await readModelDownload("deepseek-r1:7b", serving(DEEPSEEK_R1_7B, 200, seen));
    expect(download).toEqual({ totalBytes: 4683074953, modelBytes: 4683073184 });
    expect(seen.url).toBe("https://registry.ollama.ai/v2/library/deepseek-r1/manifests/7b");
    expect(seen.accept).toBe("application/vnd.docker.distribution.manifest.v2+json");
  });

  it("gives up quietly, so the estimate stands", async () => {
    expect(await readModelDownload("deepseek-r1:7b", serving({ errors: [] }, 404))).toBeNull();
    expect(await readModelDownload("deepseek-r1:7b", serving({ layers: [] }))).toBeNull();
    expect(await readModelDownload("deepseek-r1:7b", serving({ layers: [{ size: "big" }] }))).toBeNull();
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await readModelDownload("deepseek-r1:7b", offline)).toBeNull();
  });

  it("refuses a manifest that has crossed to another origin", async () => {
    let redirectMode: RequestRedirect | undefined;
    const redirected = (async (_url: string, init: RequestInit) => {
      redirectMode = init.redirect;
      const response = new Response(JSON.stringify(DEEPSEEK_R1_7B), { status: 200 });
      Object.defineProperty(response, "url", { value: "https://other.example/manifest" });
      return response;
    }) as unknown as typeof fetch;
    expect(await readModelDownload("deepseek-r1:7b", redirected)).toBeNull();
    expect(redirectMode).toBe("manual");
  });

  it("stops reading a body above 256 KiB", async () => {
    const huge = { ...DEEPSEEK_R1_7B, padding: "x".repeat(256 * 1024) };
    expect(await readModelDownload("deepseek-r1:7b", serving(huge))).toBeNull();
  });

  it("rejects excessive layer counts and non-integer sizes", async () => {
    const layer = DEEPSEEK_R1_7B.layers[0];
    expect(await readModelDownload("deepseek-r1:7b", serving({ layers: Array.from({ length: 129 }, () => layer) }))).toBeNull();
    expect(await readModelDownload("deepseek-r1:7b", serving({ layers: [{ ...layer, size: 1.5 }] }))).toBeNull();
  });
});
