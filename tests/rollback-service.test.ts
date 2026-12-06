import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCheckpointService } from "../src/main/checkpoints";
import { createRollbackService, type RollbackConversation } from "../src/main/rollback";

const exec = promisify(execFile);
let temporary: string;
let root: string;
let environment: NodeJS.ProcessEnv;

beforeEach(async () => {
  temporary = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "agenc-rollback-")));
  root = path.join(temporary, "project");
  await fs.mkdir(root);
  environment = { ...process.env, HOME: temporary, GIT_CONFIG_NOSYSTEM: "1" };
  for (const key of Object.keys(environment)) if (key.startsWith("GIT_") && key !== "GIT_CONFIG_NOSYSTEM") delete environment[key];
  const git = (...args: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: root, env: environment });
  await git("init", "-q", "-b", "main");
  await fs.writeFile(path.join(root, "a.txt"), "before\n");
  await git("add", ".");
  await git("commit", "-q", "-m", "start");
});
afterEach(async () => { await fs.rm(temporary, { recursive: true, force: true }); });

function setup(conversation: Partial<RollbackConversation> = {}) {
  const calls: string[] = [];
  const full: RollbackConversation = {
    cwd: () => root, busy: () => false, kind: () => "outside",
    rewind: async (_s, turn) => { calls.push(`rewind ${turn}`); return { ok: true, conversation: "rewound" }; },
    undo: async () => { calls.push("undo"); return { ok: true }; },
    canUndo: () => true,
    dropUndo: () => { calls.push("drop"); },
    ...conversation,
  };
  const service = createRollbackService({
    checkpoints: createCheckpointService({ storageDirectory: path.join(temporary, "storage"), env: environment }),
    conversation: full,
  });
  return { service, calls };
}
const read = () => fs.readFile(path.join(root, "a.txt"), "utf8");

async function reportWrite(service: ReturnType<typeof setup>["service"], chat: string, turn: string, file: string, content: string) {
  await service.observe({ kind: "turn-event", sessionId: chat, clientMessageId: turn,
    event: { type: "tool_call", toolName: "FileWrite", requestId: "write", input: { file_path: file, content } } });
  await service.observe({ kind: "turn-event", sessionId: chat, clientMessageId: turn,
    event: { type: "tool_result", requestId: "write" } });
  await service.observe({ kind: "turn-result", sessionId: chat, clientMessageId: turn,
    result: { stopReason: "completed", finalMessage: "", exitCode: 0 } });
}

describe("rollback", () => {
  it("restores files and conversation together, and undoes both", async () => {
    const { service, calls } = setup();
    await service.beforeTurn("chat-1", "turn-1");
    await fs.writeFile(path.join(root, "a.txt"), "after\n");
    await reportWrite(service, "chat-1", "turn-1", "a.txt", "after\n");
    expect((await service.list("chat-1")).points.map(point => point.turn)).toEqual(["turn-1"]);
    const preview = await service.preview("chat-1", "turn-1");
    expect(preview.files).toEqual([{ path: "a.txt", change: "restore" }]);
    const result = await service.restore("chat-1", "turn-1");
    expect(result).toMatchObject({ ok: true, conversation: "rewound" });
    expect(await read()).toBe("before\n");
    expect((await service.list("chat-1")).undo).toMatchObject({ turn: "turn-1", conversation: true });
    const undone = await service.undo("chat-1");
    expect(undone.ok).toBe(true);
    expect(await read()).toBe("after\n");
    expect(calls).toEqual(["drop", "rewind turn-1", "undo", "drop"]);
    expect((await service.list("chat-1")).undo).toBeNull();
    // A new turn makes it final.
    await service.beforeTurn("chat-1", "turn-2");
    expect((await service.list("chat-1")).undo).toBeNull();
  });

  it("is whole or nothing: a conversation that cannot go back leaves the files as they were", async () => {
    const { service } = setup({ rewind: async () => ({ ok: false, message: "Cannot rewind right now." }) });
    await service.beforeTurn("chat-1", "turn-1");
    await fs.writeFile(path.join(root, "a.txt"), "after\n");
    await reportWrite(service, "chat-1", "turn-1", "a.txt", "after\n");
    const result = await service.restore("chat-1", "turn-1");
    expect(result).toMatchObject({ ok: false, message: "Cannot rewind right now.", conversation: "none" });
    expect(await read()).toBe("after\n");
    expect((await service.list("chat-1")).undo).toBeNull();
  });

  it("refuses during a turn and for unknown turns", async () => {
    const { service } = setup({ busy: () => true });
    await service.beforeTurn("chat-1", "turn-1");
    expect(await service.restore("chat-1", "turn-1")).toMatchObject({ ok: false, message: "Stop the running turn first." });
    const idle = setup();
    expect(await idle.service.restore("chat-1", "nope")).toMatchObject({ ok: false });
    expect(await idle.service.restore("chat-1", "../../x")).toMatchObject({ ok: false, message: "That turn is not valid." });
  });

  it("Core: the undo puts the files back only", async () => {
    const { service } = setup({ kind: () => "core", canUndo: () => false });
    await service.beforeTurn("chat-1", "turn-1");
    await fs.writeFile(path.join(root, "a.txt"), "after\n");
    await reportWrite(service, "chat-1", "turn-1", "a.txt", "after\n");
    await service.restore("chat-1", "turn-1");
    expect((await service.list("chat-1")).undo).toMatchObject({ conversation: false });
    expect(await service.undo("chat-1")).toMatchObject({ ok: true, conversation: "none" });
    expect(await read()).toBe("after\n");
  });
});

it("keeps later work in a shared project and rechecks checked files at confirmation", async () => {
  const { service } = setup();
  const edit = async (chat: string, turn: string, file: string, content: string) => {
    await service.beforeTurn(chat, turn);
    await fs.writeFile(path.join(root, file), content);
    await reportWrite(service, chat, turn, file, content);
  };
  await edit("A", "one", "a.txt", "Chat A\n");
  await edit("B", "one", "README.md", "Chat B\n");
  const preview = await service.preview("A", "one");
  expect(preview.files.map(f => f.path)).toEqual(["a.txt"]);
  expect(preview.conflicts?.map(f => f.path)).toEqual(["README.md"]);
  await fs.appendFile(path.join(root, "README.md"), "Later edit\n");
  expect((await service.restore("A", "one", preview.conflicts)).ok).toBe(false);
  expect(await read()).toBe("Chat A\n");
  expect((await service.restore("A", "one")).ok).toBe(true);
  expect(await read()).toBe("before\n");
  await fs.writeFile(path.join(root, "new.txt"), "after restore\n");
  expect((await service.undo("A")).ok).toBe(true);
  expect(await read()).toBe("Chat A\n");
  expect(await fs.readFile(path.join(root, "README.md"), "utf8")).toBe("Chat B\nLater edit\n");
  expect(await fs.readFile(path.join(root, "new.txt"), "utf8")).toBe("after restore\n");
});

it("keeps another writer's changes to the same file, including edits between two turns of this chat", async () => {
  const { service } = setup();
  await service.beforeTurn("A", "one");
  await fs.writeFile(path.join(root, "a.txt"), "first edit\n");
  await reportWrite(service, "A", "one", "a.txt", "first edit\n");
  await fs.appendFile(path.join(root, "a.txt"), "personal note\n");
  await service.beforeTurn("A", "two");
  await fs.appendFile(path.join(root, "a.txt"), "second edit\n");
  await reportWrite(service, "A", "two", "a.txt", await read());
  const first = await service.preview("A", "one");
  expect(first.files).toEqual([]);
  expect(first.conflicts?.map(f => f.path)).toEqual(["a.txt"]);
  expect((await service.preview("A", "two")).files.map(f => f.path)).toEqual(["a.txt"]);
  expect((await service.restore("A", "one", first.conflicts)).ok).toBe(true);
  expect(await read()).toBe("before\n");
  await fs.writeFile(path.join(root, "a.txt"), "after restore\n");
  expect((await service.undo("A")).ok).toBe(false);
  expect(await read()).toBe("after restore\n");
});

it("warns before Core rewinds the chat and offers conversation undo for outside agents", async () => {
  for (const kind of ["core", "outside"] as const) {
    const { service } = setup({ kind: () => kind });
    await service.beforeTurn(kind, "one");
    expect(await service.preview(kind, "one")).toMatchObject({ ok: true, undoConversation: kind === "outside" });
  }
});

it("holds the chat through the conversation rewind as well as the file write", async () => {
  let finish!: () => void;
  let entered!: () => void;
  const rewinding = new Promise<void>(resolve => { entered = resolve; });
  const { service } = setup({ rewind: async () => {
    entered();
    await new Promise<void>(resolve => { finish = resolve; });
    return { ok: true };
  } });
  await service.beforeTurn("A", "one");
  const restore = service.restore("A", "one");
  await rewinding;
  expect((await service.undo("A")).ok).toBe(false);
  await expect(service.submit("A", "two", async () => true)).rejects.toThrow("Wait");
  finish();
  expect((await restore).ok).toBe(true);
});

it("admits a turn while its checkpoint is taken, and settles recorded only once the checkpoint exists", async () => {
  const { service } = setup();
  const refs = () => exec("git", ["for-each-ref", "--format=%(refname)", "refs/agenc/checkpoints/"], { cwd: root, env: environment })
    .then(result => result.stdout.trim());
  let admittedWith: Promise<void> | undefined;
  let refsAtAdmission = "unset";
  const admission = service.submit("chat-1", "turn-1", async (recorded) => {
    admittedWith = recorded;
    refsAtAdmission = await refs();
    return "admitted";
  });
  expect(await admission).toBe("admitted");
  // The turn's setup ran before the checkpoint was written: the git work no longer delays it.
  expect(refsAtAdmission).toBe("");
  await admittedWith;
  expect(await refs()).toBe("refs/agenc/checkpoints/chat-1/turn-1");
  // The chat stays exclusive until the checkpoint settled; afterwards a restore may run.
  let nextRecorded: Promise<void> | undefined;
  await expect(service.submit("chat-1", "turn-2", async (recorded) => { nextRecorded = recorded; return "next"; })).resolves.toBe("next");
  // The next turn's checkpoint is still being written after its admission: the test ends once it exists, so
  // the cleanup does not delete the folder under git's feet.
  await nextRecorded;
  expect(await refs()).toBe("refs/agenc/checkpoints/chat-1/turn-1\nrefs/agenc/checkpoints/chat-1/turn-2");
});
