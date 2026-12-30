import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inspectTurnNotification, toUiTurnEventFromNotification } from "../../turn-notification.js";
import { promptEventFromNotification } from "../../../vendor/agenc-sdk/events.js";
import { CoreChatPictures, emitPictures } from "../../chatPictures.js";
import { outsideInput } from "./attachments.js";
import { AcpEngine } from "./acpEngine.js";
import { ClaudeEngine } from "./claudeEngine.js";
import { CodexEngine } from "./codexEngine.js";
import { PiEngine } from "./piEngine.js";
import { FakeProcess, readFixture } from "./fakeProcess.js";
import type { OutsideAgentId } from "../../../shared/outsideAgents.js";
import type { OutsideAgentEvent } from "./engine.js";

const lines = (file: string) => readFixture(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"));
const claude = lines("claude-pictures.jsonl");
const codex = lines("codex-pictures.jsonl");
const modelList = lines("codex-model-pick.jsonl")[1]!.result;
const prompt = "Describe the color and shape in each attached picture, then repeat the word from the text file. One sentence. Use no tools.";
const images = (claude[0]!.record as { message: { content: { source?: { media_type: string; data: string } }[] } }).message.content
  .flatMap(block => block.source ? [{ mimeType: block.source.media_type, data: block.source.data }] : []);
const files = [{ path: "/work/note.txt", text: "orchard" }];
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
const dirs: string[] = [];
async function directory() { const dir = await mkdtemp(join(tmpdir(), "agenc-picture-")); dirs.push(dir); return dir; }
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true }); });

describe("pictures sent and received on the CLIs' recorded streams", () => {
  it("Claude Code sends the recorded native blocks and commits the recorded answer", async () => {
    const process = new FakeProcess((message, proc) => {
      if (message.type === "user") for (const line of claude.slice(1)) proc.emit(line.record);
    });
    const engine = new ClaudeEngine({ spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send(prompt, { images, files });
    await flush();
    expect(process.written.at(-1)).toMatchObject(claude[0]!.record as object);
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text: (claude.at(-1)!.record as { message: { content: { text: string }[] } }).message.content.at(-1)!.text }));
    process.exit(0);
  });

  it("Codex sends in-memory image URLs and replays the recorded item", async () => {
    const process = new FakeProcess((message, proc) => {
      if (!message.id) return;
      const result = message.method === "model/list" ? modelList : message.method === "thread/start" ? { thread: { id: "thread" }, model: "gpt-6-luna" } : {};
      proc.emit({ id: message.id, result });
      if (message.method === "turn/start") for (const line of codex.slice(1)) proc.emit(line.record);
    });
    const engine = new CodexEngine({ cwd: "/work", externallySandboxed: true, clientVersion: "test", spawn: async () => process });
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send(prompt, { images, files });
    await flush();
    expect(process.written.at(-1)).toMatchObject(codex[0]!.record as object);
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text: (codex.at(-1)!.record as { params: { item: { text: string } } }).params.item.text }));
    process.exit(0);
  });

  it("receives a Codex MCP screenshot and an inline image generation result", async () => {
    const process = new FakeProcess((message, proc) => proc.emit({ id: message.id, result:
      message.method === "thread/start" ? { thread: { id: "thread" } } : {} }));
    const engine = new CodexEngine({ cwd: "/work", clientVersion: "test", externallySandboxed: true, spawn: async () => process });
    const pictures: OutsideAgentEvent[] = [];
    engine.onEvent(event => { if (event.type === "picture_bytes") pictures.push(event); });
    await engine.send("draw");
    const block = { type: "image", ...images[0] };
    const completed = (item: object) => process.emit({ method: "item/completed", params: { threadId: "thread", turnId: "turn", item } });
    completed({ type: "mcpToolCall", id: "tool", status: "completed", server: "desktop", tool: "browser_screenshot", result: { content: [block] } });
    completed({ type: "imageGeneration", id: "generation", result: images[1]!.data });
    completed({ type: "mcpToolCall", id: "failed", status: "failed", tool: "camera", result: { content: [block] } });
    expect(pictures).toEqual([{ type: "picture_bytes", origin: "opened", ...images[0] }, { type: "picture_bytes", origin: "made", ...images[1] }]);
    process.exit(0);
  });

  it("replays OpenCode's free vision model with an image and an embedded document", async () => {
    const stream = lines("acp-opencode-pictures.jsonl");
    const handshake = JSON.parse(String(lines("acp-opencode-handshake.jsonl")[1]!.line)).result;
    const process = new FakeProcess((message, proc) => {
      if (message.method === "session/prompt") {
        for (const line of stream.slice(1)) proc.emit(line.record);
      }
      const result = message.method === "initialize" ? handshake : message.method === "session/new"
        ? { sessionId: "sid" } : { stopReason: "end_turn" };
      proc.emit({ id: message.id, result });
    });
    const engine = acp("opencode", process);
    const events: OutsideAgentEvent[] = [];
    engine.onEvent(event => events.push(event));
    await engine.send("Describe the shape and color in the attached picture and repeat the word in the text file. One sentence. Do not use tools.",
      { images: images.slice(0, 1), files });
    await flush();
    expect(process.written.at(-1)).toMatchObject(stream[0]!.record as object);
    expect(events).toContainEqual(expect.objectContaining({ type: "message", text: expect.stringMatching(/red circle.*orchard/i) }));
    process.exit(0);
  });

  it.each(["grok", "antigravity", "gemini", "opencode", "hermes"] as const)("negotiates %s image and text blocks from its recorded hello", async harness => {
    const handshake = JSON.parse(String(lines(`acp-${harness}-handshake.jsonl`)[1]!.line)).result;
    const process = new FakeProcess((m, proc) => {
      proc.emit({ id: m.id, result: m.method === "initialize" ? handshake : m.method === "session/new" ? { sessionId: "sid" } : { stopReason: "end_turn" } });
    });
    const engine = acp(harness, process);
    expect(await engine.acceptsImages()).toBe(true);
    await engine.send(prompt, { images, files });
    expect(process.written.at(-1)).toMatchObject({ method: "session/prompt", params: { prompt: [
      { type: "text", text: prompt },
      harness === "hermes" ? { type: "text", text: "File: note.txt\norchard" }
        : { type: "resource", resource: { uri: "file:///work/note.txt", text: "orchard" } },
      ...images.map(image => ({ type: "image", ...image })),
    ] } });
    process.exit(0);
  });

  it("never writes an ACP prompt if the agent omits image support", async () => {
    const process = new FakeProcess((m, proc) => proc.emit({ id: m.id, result: { protocolVersion: 1, sessionId: "sid" } }));
    const engine = acp("gemini", process);
    expect(await engine.acceptsImages()).toBe(false);
    await expect(engine.send(prompt, { images, files })).rejects.toThrow(/does not accept/);
    expect(process.written).not.toContainEqual(expect.objectContaining({ method: "session/prompt" }));
    process.exit(0);
  });

  it.each([true, false])("Pi gates its RPC images on the selected model (vision %s)", async vision => {
    const process = new FakeProcess((m, proc) => proc.emit({ id: m.id, type: "response", command: m.type, success: true,
      data: m.type === "get_state" ? { sessionId: "sid", model: { id: "model", input: vision ? ["text", "image"] : ["text"] } } : {} }));
    const engine = new PiEngine({ spawn: async () => process });
    expect(await engine.acceptsImages()).toBe(vision);
    if (vision) {
      await engine.send(prompt, { images, files });
      expect(process.written.at(-1)).toMatchObject({ type: "prompt", message: expect.stringContaining("orchard"), images: images.map(image => ({ type: "image", ...image })) });
    } else {
      await expect(engine.send(prompt, { images, files })).rejects.toThrow(/does not accept/);
      expect(process.written).not.toContainEqual(expect.objectContaining({ type: "prompt" }));
    }
    process.exit(0);
  });
});

function acp(harness: OutsideAgentId, process: FakeProcess) {
  return new AcpEngine({ harness, label: harness, cwd: "/work", clientVersion: "test", spawn: async () => ({ process, mcpServers: [] }) });
}

describe("approved prompt files and tool pictures", () => {
  it("reads only selected inodes, removes their markers and keeps UTF-8 file contents separate", async () => {
    const dir = await directory();
    const image = join(dir, "a (1).png"), file = join(dir, "read me.txt");
    await writeFile(image, Buffer.from(images[0]!.data, "base64"));
    await writeFile(file, "café");
    const approved = new Map([[image, await stat(image)], [file, await stat(file)]]);
    const request = { sessionId: "oa-a", operationId: "op", clientMessageId: "cm",
      content: `look\n\n![attachment](${image})\n\nAttached file: ${file}`, imageAttachments: [image], textAttachments: [file] };
    expect(await outsideInput(request, approved)).toEqual({ text: "look", images: [images[0]], files: [{ path: file, text: "café" }] });
    await expect(outsideInput(request, new Map())).rejects.toThrow(/Select the attachment/);
    await rename(file, file + ".old");
    await symlink(file + ".old", file);
    await expect(outsideInput(request, approved)).rejects.toThrow();
  });

  it("projects a Core screenshot only with the timeline on and a successful result", () => {
    const convert = (timeline: boolean, isError = false) => {
      const message = { method: "event.session_event", params: { sessionId: "s", event: { type: "tool_call_completed",
        payload: { callId: "call", toolName: "browser_screenshot", isError, result: { content: [{ type: "image", ...images[0] }] } } } } } as never;
      return toUiTurnEventFromNotification(inspectTurnNotification(message), promptEventFromNotification(message), {
        timeline, keepPictures: () => ["/cache/screenshot.png"],
      });
    };
    expect(convert(true)).toMatchObject({ type: "tool_result", pictures: ["/cache/screenshot.png"] });
    expect(convert(true, true)).not.toHaveProperty("pictures");
    expect(convert(false)).not.toHaveProperty("pictures");
  });

  it("keeps an MCP screenshot and restores it only for its owning session and turn", async () => {
    const store = new CoreChatPictures(await directory());
    const block = { type: "image", ...images[0] };
    const saved = store.keep("s", "a", { content: [block] }, "browser_screenshot");
    expect(saved).toHaveLength(1);
    expect(readFileSync(saved[0]!)).toEqual(Buffer.from(images[0]!.data, "base64"));
    expect(store.keep("s", "a", [block], "browser_screenshot")).toEqual(saved);
    expect(await store.list("s", ["a"])).toEqual([{ turnId: "a", origin: "opened", paths: saved }]);
    expect(await store.list("s", ["b"])).toEqual([]);
    expect(await store.list("x", ["a"])).toEqual([]);
    expect(store.keep("s", "a", [{ ...block, data: "aGVsbG8=" }], "draw")).toEqual([]);
    const events: OutsideAgentEvent[] = [];
    emitPictures([{ type: "content", content: block }], "made", event => events.push(event));
    expect(events).toEqual([{ type: "picture_bytes", origin: "made", ...images[0] }]);
  });
});

it("a selected private file reserves the chat, Messages refuses even ordinary attachments", async () => {
  const {chatWallet} = await import("../../chatWallet.js");
  const profile = await directory();
  const project = await directory();
  const appData = await directory();
  const secondProfile = join(appData, "AgenC");
  await mkdir(secondProfile);
  const other = join(secondProfile, "settings.txt");
  await writeFile(other, "another profile");
  const file = join(profile,"settings.txt"), note = join(project,"note.txt");
  await writeFile(file,"invented settings");
  await writeFile(note,"ordinary text");
  const approved = new Map([[file,await stat(file)],[note,await stat(note)],[other,await stat(other)]]);
  const send = (sessionId:string, path:string) => outsideInput({
    sessionId,operationId:"op",clientMessageId:"cm",content:"read",textAttachments:[path],
  },approved,profile,appData);
  expect((await send("attached",file)).files[0]!.text).toBe("invented settings");
  expect(chatWallet.state("attached")).toBe("wallet");
  chatWallet.mark("talks","messages");
  expect((await send("plain",note)).files[0]!.text).toBe("ordinary text");
  expect(chatWallet.state("plain")).toBeUndefined();
  for (const path of [note, file, other]) await expect(send("talks",path)).rejects.toThrow(/Messages and public Market/);
});
