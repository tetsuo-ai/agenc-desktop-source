import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { DisplayArtifactReadCoordinator } from "../src/main/displayArtifact.js";

const content = Buffer.from("image bytes");
const id = createHash("sha256").update(content).digest("hex");
const occurrence = { id, digest: id, kind: "image" as const, mimeType: "image/png", size: content.length, title: "image.png" };
const snapshot = (items: typeof occurrence[]) => ({ sessionId: "own", events: [{ type: "tool_call_completed", payload: { displayAttachments: items } }] } as never);

it("shares one authorization snapshot, deduplicates reads and bounds session concurrency", async () => {
  const coordinator = new DisplayArtifactReadCoordinator();
  const entries = Array.from({ length: 20 }, (_, index) => {
    const data = Buffer.from(`image ${index}`);
    const digest = createHash("sha256").update(data).digest("hex");
    return { request: { ...occurrence, id: digest, digest, size: data.length, title: `${index}.png` }, data };
  });
  const transcript = vi.fn(async () => snapshot(entries.map(item => item.request)));
  let active = 0, maximum = 0;
  const artifact = vi.fn(async (params: { id: string; offset: number }) => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => setTimeout(resolve, 2));
    active--;
    const item = entries.find(value => value.request.id === params.id)!;
    return { sessionId: "own", id: params.id, encoding: "base64", data: item.data.toString("base64"), size: item.data.length, offset: 0, nextOffset: null } as never;
  });
  const reads = entries.flatMap(item => [coordinator.read("own", item.request, true, transcript, artifact), coordinator.read("own", item.request, true, transcript, artifact)]);
  expect(await Promise.all(reads)).toHaveLength(40);
  expect(transcript).toHaveBeenCalledTimes(1);
  expect(artifact).toHaveBeenCalledTimes(20);
  expect(maximum).toBeLessThanOrEqual(4);
});

it("refreshes a missing id once and retries bounded Core backpressure and later reads", async () => {
  const coordinator = new DisplayArtifactReadCoordinator();
  const transcript = vi.fn().mockResolvedValueOnce(snapshot([])).mockResolvedValue(snapshot([occurrence]));
  const artifact = vi.fn().mockRejectedValueOnce(new Error("too many queued requests"))
    .mockResolvedValue({ sessionId: "own", id, encoding: "base64", data: content.toString("base64"), size: content.length, offset: 0, nextOffset: null });
  await expect(coordinator.read("own", occurrence, true, transcript, artifact)).resolves.toMatchObject({ kind: "image" });
  expect(transcript).toHaveBeenCalledTimes(2);
  expect(artifact).toHaveBeenCalledTimes(2);
  artifact.mockRejectedValueOnce(new Error("temporary failure"));
  await expect(coordinator.read("own", occurrence, true, transcript, artifact)).rejects.toThrow("temporary failure");
  await expect(coordinator.read("own", occurrence, true, transcript, artifact)).resolves.toMatchObject({ kind: "image" });
});

it("refreshes absent occurrences at most once per interval and stops after three backpressure attempts", async () => {
  const interval = 20;
  const coordinator = new DisplayArtifactReadCoordinator({ refreshIntervalMs: interval });
  const calls: number[] = [];
  const transcript = vi.fn(async () => { calls.push(Date.now()); return snapshot([]); });
  const artifact = vi.fn();
  const results = await Promise.allSettled(Array.from({ length: 20 }, (_, index) => coordinator.read("own", { ...occurrence, title: `${index}.png` }, true, transcript, artifact)));
  expect(results.every(result => result.status === "rejected")).toBe(true);
  expect(artifact).not.toHaveBeenCalled();
  // The first load and the first refresh may be back to back; every later refresh waits a full interval.
  expect(calls.length).toBeLessThanOrEqual(8);
  for (let index = 2; index < calls.length; index++) expect(calls[index]! - calls[index - 1]!).toBeGreaterThanOrEqual(interval - 1);
  coordinator.clear();
  const fresh = new DisplayArtifactReadCoordinator();
  const fullTranscript = vi.fn(async () => snapshot([occurrence]));
  const busy = vi.fn(async () => { throw new Error("too many queued requests"); });
  await expect(fresh.read("own", occurrence, true, fullTranscript, busy)).rejects.toThrow("too many queued requests");
  expect(busy).toHaveBeenCalledTimes(3);
});

it("waits out the refresh interval for an attachment that arrives right after a refresh", async () => {
  const coordinator = new DisplayArtifactReadCoordinator({ refreshIntervalMs: 50 });
  const second = { ...occurrence, title: "second.png" };
  const transcript = vi.fn()
    .mockResolvedValueOnce(snapshot([]))
    .mockResolvedValueOnce(snapshot([occurrence]))
    .mockResolvedValue(snapshot([occurrence, second]));
  const artifact = vi.fn(async () => ({ sessionId: "own", id, encoding: "base64", data: content.toString("base64"), size: content.length, offset: 0, nextOffset: null }) as never);
  await expect(coordinator.read("own", occurrence, true, transcript, artifact)).resolves.toMatchObject({ title: "image.png" });
  expect(transcript).toHaveBeenCalledTimes(2);
  await expect(coordinator.read("own", second, true, transcript, artifact)).resolves.toMatchObject({ title: "second.png" });
  expect(transcript).toHaveBeenCalledTimes(3);
});

it("skips a malformed attachment entry without failing the valid one", async () => {
  const coordinator = new DisplayArtifactReadCoordinator();
  const transcript = vi.fn(async () => ({ sessionId: "own", events: [
    null, { type: "tool_call_completed" }, { type: "tool_call_completed", payload: { displayAttachments: "bad" } },
    { type: "tool_call_completed", payload: { displayAttachments: [null, { kind: { toString: null } }, occurrence] } },
  ] }) as never);
  const artifact = vi.fn(async () => ({ sessionId: "own", id, encoding: "base64", data: content.toString("base64"), size: content.length, offset: 0, nextOffset: null }) as never);
  await expect(coordinator.read("own", occurrence, true, transcript, artifact)).resolves.toMatchObject({ kind: "image" });
});
