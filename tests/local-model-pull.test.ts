import { describe, expect, it, vi } from "vitest";

import { installModel } from "../src/main/localModels.js";

const response = (body: ReadableStream<Uint8Array>): typeof fetch =>
  (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

describe("Ollama pull completion", () => {
  it("does not report success for a clean stream end without a success event", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"status":"pulling manifest"}\n'));
        controller.close();
      },
    });
    expect(await installModel("x:7b", () => {}, { fetchImpl: response(stream) }))
      .toEqual({ ok: false, reason: expect.stringMatching(/before it finished/i) });
  });

  it("aborts a pull after 120 seconds without another progress event", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      start() {},
    });
    try {
      const running = installModel("x:7b", () => {}, { fetchImpl: response(stream) });
      await vi.advanceTimersByTimeAsync(120_001);
      expect(await running).toEqual({ ok: false, reason: expect.stringMatching(/no progress/i) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits through a silent verify phase that outlasts the download timeout", async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { feed = controller; } });
    try {
      const running = installModel("x:70b", () => {}, { fetchImpl: response(stream) });
      feed.enqueue(encoder.encode('{"status":"pulling abc123","total":10,"completed":10}\n'));
      feed.enqueue(encoder.encode('{"status":"verifying sha256 digest"}\n'));
      // Hashing tens of GB on a slow disk: minutes with no event.
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      feed.enqueue(encoder.encode('{"status":"writing manifest"}\n{"status":"success"}\n'));
      feed.close();
      expect(await running).toEqual({ ok: true, tag: "x:70b" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("still gives up on a local phase that never ends", async () => {
    vi.useFakeTimers();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":"verifying sha256 digest"}\n'));
      },
    });
    try {
      const running = installModel("x:70b", () => {}, { fetchImpl: response(stream) });
      await vi.advanceTimersByTimeAsync(30 * 60_000 + 1);
      expect(await running).toEqual({ ok: false, reason: expect.stringMatching(/no progress/i) });
    } finally {
      vi.useRealTimers();
    }
  });

  it("finishes on Ollama's success event even if the stream stays open", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":"writing manifest"}\n{"status":"success"}\n'));
      },
    });
    expect(await installModel("x:7b", () => {}, { fetchImpl: response(stream) }))
      .toEqual({ ok: true, tag: "x:7b" });
  });

  it("ignores anything Ollama sends after success in the same chunk", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":"success"}\n{"error":"late noise"}\n'));
        controller.close();
      },
    });
    expect(await installModel("x:7b", () => {}, { fetchImpl: response(stream) }))
      .toEqual({ ok: true, tag: "x:7b" });
  });

  it("accepts a terminal success event", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"status":"success"}\n'));
        controller.close();
      },
    });
    expect(await installModel("x:7b", () => {}, { fetchImpl: response(stream) }))
      .toEqual({ ok: true, tag: "x:7b" });
  });
});
