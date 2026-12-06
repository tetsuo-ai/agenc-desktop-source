import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import * as displayArtifact from "../src/main/displayArtifact.js";
import { DisplayArtifactReadCoordinator, readVerifiedArtifact } from "../src/main/displayArtifact.js";
import { verifiedFileAction } from "../src/main/generatedMedia.js";

const bytes = Buffer.from("sample file");
const id = createHash("sha256").update(bytes).digest("hex");
const entry = { id, digest: id, kind: "file", title: "report.csv", mimeType: "text/csv", size: bytes.length };
const transcript = vi.fn(async () => ({ schemaVersion: 2, sessionId: "own", runId: "r", historyEpoch: "e", asOfSequence: 1, messages: [], events: [{ eventId: "e", committedSequence: 1, type: "tool_call_completed", payload: { callId: "c", displayAttachments: [entry] } }] } as never));
const artifact = vi.fn(async () => ({ sessionId: "own", id, encoding: "base64", data: bytes.toString("base64"), size: bytes.length, offset: 0, nextOffset: null } as never));
type Read = DisplayArtifactReadCoordinator["read"];
const readOnce = (...args: Parameters<Read>) => new DisplayArtifactReadCoordinator().read(...args);

it("reads only ids in the renderer's attached session and never accepts paths", async () => {
  const reads = new DisplayArtifactReadCoordinator();
  expect(await reads.read("own", entry as never, true, transcript, artifact)).toMatchObject({ mimeType: "text/csv", size: bytes.length });
  const before = artifact.mock.calls.length;
  await expect(reads.read("other", entry as never, false, transcript, artifact)).rejects.toThrow();
  await expect(reads.read("own", { ...entry, id: "../file" } as never, true, transcript, artifact)).rejects.toThrow();
  await expect(reads.read("own", { ...entry, id: "b".repeat(64) } as never, true, transcript, artifact)).rejects.toThrow();
  expect(artifact.mock.calls.length).toBe(before);
  expect(transcript.mock.calls.length).toBe(2);
});

it("rejects a mismatched response or MIME", async () => {
  await expect(readOnce("own", entry, true, transcript, async () => ({ sessionId: "other", id, encoding: "base64", data: bytes.toString("base64"), size: bytes.length } as never))).rejects.toThrow();
  await expect(readOnce("own", entry, true, async () => ({ ...(await transcript()), events: [{ eventId: "e", committedSequence: 1, type: "tool_call_completed", payload: { callId: "c", displayAttachments: [{ ...entry, mimeType: "text/html" }] } }] } as never), artifact)).rejects.toThrow();
});

it("assembles a multi-chunk image and rejects a wrong digest", async () => {
  const image = Buffer.alloc(512 * 1024 + 13, 0x7a);
  const imageId = createHash("sha256").update(image).digest("hex");
  const imageEntry = { ...entry, id: imageId, digest: imageId, kind: "image", mimeType: "image/png", size: image.length };
  const imageTranscript = async () => ({ ...(await transcript()), events: [{ eventId: "e", committedSequence: 1, type: "tool_call_completed", payload: { callId: "c", displayAttachments: [imageEntry] } }] } as never);
  const offsets: number[] = [];
  const read = async (params: { offset?: number }) => {
    const offset = params.offset ?? 0;
    offsets.push(offset);
    const end = Math.min(offset + 512 * 1024, image.length);
    return { sessionId: "own", id: imageId, encoding: "base64" as const, data: image.subarray(offset, end).toString("base64"), size: image.length, offset, nextOffset: end === image.length ? null : end };
  };
  await expect(readOnce("own", imageEntry, true, imageTranscript, read)).resolves.toMatchObject({ data: image.toString("base64"), kind: "image" });
  expect(offsets).toEqual([0, 512 * 1024]);
  const corrupted = Buffer.from(image);
  corrupted[0] = corrupted[0]! ^ 1;
  await expect(readOnce("own", imageEntry, true, imageTranscript, async (params: { offset?: number }) => {
    const offset = params.offset ?? 0;
    const end = Math.min(offset + 512 * 1024, corrupted.length);
    return { sessionId: "own", id: imageId, encoding: "base64", data: corrupted.subarray(offset, end).toString("base64"), size: corrupted.length, offset, nextOffset: end === corrupted.length ? null : end } as never;
  })).rejects.toThrow("bytes are invalid");
  await expect(readOnce("own", imageEntry, true, async () => ({ ...(await imageTranscript()), events: [{ eventId: "e", committedSequence: 1, type: "tool_call_completed", payload: { callId: "c", displayAttachments: [{ ...imageEntry, digest: id }] } }] } as never), read)).rejects.toThrow();
});

it("reads a reference-only chart for rendering", async () => {
  const chart = { version: 1, kind: "category", title: "Sales", categories: ["Jan"], series: [{ name: "Revenue", values: [12] }] };
  const source = Buffer.from(JSON.stringify(chart));
  const chartId = createHash("sha256").update(source).digest("hex");
  const chartEntry = { id: chartId, digest: chartId, kind: "chart", title: "Sales", mimeType: "application/vnd.agenc.chart+json", size: source.length };
  const chartTranscript = async () => ({ ...(await transcript()), events: [{ eventId: "e", committedSequence: 1, type: "tool_call_completed", payload: { callId: "c", displayAttachments: [chartEntry] } }] } as never);
  await expect(readOnce("own", chartEntry, true, chartTranscript, async () => ({ sessionId: "own", id: chartId, encoding: "base64", data: source.toString("base64"), size: source.length, offset: 0, nextOffset: null } as never))).resolves.toMatchObject({ kind: "chart", data: source.toString("base64") });
});

it("authorizes the requested occurrence when identical bytes have different metadata", async () => {
  const image = { ...entry, kind: "image", mimeType: "image/png", title: "picture.png" };
  const both = async () => ({ ...(await transcript()), events: [{ type: "tool_call_completed", payload: { displayAttachments: [entry, image] } }] } as never);
  await expect(readOnce("own", image, true, both, artifact)).resolves.toMatchObject({ kind: "image", mimeType: "image/png", title: "picture.png" });
  await expect(readOnce("own", { ...image, title: "wrong.png" }, true, both, artifact)).rejects.toThrow("unavailable");
});

it("accepts chunks shorter than asked and continues at each nextOffset", async () => {
  const content = Buffer.from("0123456789");
  const digest = createHash("sha256").update(content).digest("hex");
  const requests: { offset?: number; length?: number }[] = [];
  const read = vi.fn(async (params: { offset?: number; length?: number }) => {
    requests.push({ offset: params.offset, length: params.length });
    const offset = params.offset ?? 0;
    const end = Math.min(offset + 3, content.length);
    return { sessionId: "own", id: digest, encoding: "base64", size: content.length, offset,
      data: content.subarray(offset, end).toString("base64"), nextOffset: end === content.length ? null : end } as never;
  });
  expect((await readVerifiedArtifact("own", digest, content.length, digest, read)).equals(content)).toBe(true);
  expect(requests).toEqual([{ offset: 0, length: 10 }, { offset: 3, length: 7 }, { offset: 6, length: 4 }, { offset: 9, length: 1 }]);
});

it("rejects a non-final chunk that does not advance without issuing more reads", async () => {
  const large = Buffer.alloc(512 * 1024 + 1, 1);
  const digest = createHash("sha256").update(large).digest("hex");
  const read = vi.fn(async () => ({ sessionId: "own", id: digest, encoding: "base64", size: large.length,
    offset: 0, data: "", nextOffset: 0 } as never));
  await expect(readVerifiedArtifact("own", digest, large.length, digest, read)).rejects.toThrow("invalid");
  expect(read).toHaveBeenCalledTimes(1);
});

it("ends a stalled artifact read at the overall deadline", async () => {
  vi.useFakeTimers();
  try {
    const stalled = vi.fn(() => new Promise<never>(() => {}));
    const pending = readVerifiedArtifact("own", id, bytes.length, id, stalled);
    const rejected = expect(pending).rejects.toThrow("unavailable");
    await vi.advanceTimersByTimeAsync(15_001);
    await rejected;
    expect(stalled).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it("reveals copied artifacts and opens only verified media", async () => {
  const shell = { showItemInFolder: vi.fn(), openPath: vi.fn(async () => "") };
  expect(await verifiedFileAction("/tmp/report.csv", "reveal", false, shell)).toBe(true);
  expect(shell.showItemInFolder).toHaveBeenCalledWith("/tmp/report.csv");
  expect(await verifiedFileAction("/tmp/report.csv", "open", false, shell)).toBe(false);
  expect(shell.openPath).not.toHaveBeenCalled();
  expect(await verifiedFileAction("/tmp/image.png", "open", true, shell)).toBe(true);
  expect(shell.openPath).toHaveBeenCalledWith("/tmp/image.png");
});

it("keeps no unused display artifact paths", () => {
  expect(displayArtifact).not.toHaveProperty("readSessionDisplayArtifact");
  const daemon = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
  const method = /async readDisplayArtifact\([\s\S]*?\n {2}\}\n/u.exec(daemon)?.[0];
  expect(method).toContain("DAEMON_METHOD.sessionTranscriptV2");
  expect(method).not.toContain('"session.transcript.v2"');
  const component = readFileSync(new URL("../src/renderer/src/components/DisplayAttachment.tsx", import.meta.url), "utf8");
  expect(component).not.toMatch(/"open"|video\//u);
  const ipc = readFileSync(new URL("../src/main/ipc.ts", import.meta.url), "utf8");
  expect(ipc).not.toMatch(/video\/(mp4|webm)/u);
});
