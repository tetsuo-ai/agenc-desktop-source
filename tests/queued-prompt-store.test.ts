import { afterEach, describe, expect, it, vi } from "vitest";

import { editQueuedMessage } from "../src/renderer/src/components/QueuedMessages.js";
import { nextQueuedPrompt } from "../src/renderer/src/queuedPromptDrain.js";
import {
  EMPTY_QUEUED_PROMPTS,
  carryQueuedPrompt,
  coreHasPrompt,
  dropDeliveredPrompts,
  forgetQueuedPrompts,
  handOffQueuedPrompt,
  heldQueuedSessions,
  loadQueuedPrompts,
  pauseQueuedPrompts,
  resolveHandOff,
  resumeQueuedPrompts,
  retryItemFor,
  returnQueuedPrompt,
  saveQueuedPrompts,
  settleQueuedPrompt,
  transcriptConfirmsMessages,
  transferQueuedPrompt,
  withQueued,
  type QueuedPromptState,
} from "../src/renderer/src/queuedPromptStore.js";
import {
  createSessionProjection,
  reduceSessionProjection,
  type SessionProjection,
} from "../src/renderer/src/sessionProjection.js";

const KEY = "agenc-desktop:queued-prompts:";

function stubSessionStorage(
  failWrite: (key: string, value: string) => boolean = () => false,
): Map<string, string> {
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    sessionStorage: {
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (failWrite(key, value)) throw new Error("QuotaExceededError");
        values.set(key, value);
      },
      removeItem: (key: string) => { values.delete(key); },
    },
  });
  return values;
}

afterEach(() => vi.unstubAllGlobals());

const retryItem = {
  kind: "user" as const,
  id: "failed-user",
  text: "Retry this",
  delivery: "failed" as const,
  clientMessageId: "client-retry",
};

const waiting: QueuedPromptState = {
  ...EMPTY_QUEUED_PROMPTS,
  queued: {
    "session-1": [
      { id: "q-1", text: "Second message" },
      { id: "q-2", text: "Look at this\n\n![attachment](/tmp/a.png)", imageAttachments: ["/tmp/a.png"] },
      { id: "q-3", text: "Retry this", retryItem },
    ],
    "session-2": [{ id: "q-4", text: "Other chat" }],
  },
};

const ids = { clientMessageId: "client-1", operationId: "op-1" };

function hydrated(entries: readonly { readonly id: string; readonly text: string; readonly clientMessageId?: string }[]): SessionProjection {
  const loading = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "r-1" });
  return reduceSessionProjection(loading, {
    type: "hydrate_succeeded",
    requestId: "r-1",
    marks: [],
    snapshot: {
      schemaVersion: 2,
      sessionId: "session-1",
      asOfSequence: entries.length,
      entries: entries.map((entry, index) => ({ ...entry, role: "user", sequence: index + 1 })),
    },
  });
}

/** This window submitted the prompt; Desktop has only reserved its turn. */
function submitted(): SessionProjection {
  return reduceSessionProjection(hydrated([]), {
    type: "submit_requested", operationId: "op-1", clientMessageId: "client-1",
    itemId: "user-client-1", content: "Second message", submittedAt: 1,
  });
}

function turnState(projection: SessionProjection, turnId?: string): SessionProjection {
  return reduceSessionProjection(projection, {
    type: "turn_state",
    activeTurn: {
      sessionId: "session-1", operationId: "op-1", clientMessageId: "client-1",
      ...(turnId !== undefined ? { turnId } : {}),
      phase: turnId !== undefined ? "streaming" : "submitting",
      startedAt: new Date(0).toISOString(), permissionRequestIds: [], elicitationRequestIds: [],
    },
  });
}

describe("queued prompts across a reload", () => {
  it("restores selected outside files and only retains still-attached files after editing", () => {
    stubSessionStorage();
    const image = "/work/picture (1).png", file = "/work/note.txt";
    const item = { id: "q", text: `Look\n![attachment](${image})\nAttached file: ${file}`, imageAttachments: [image], textAttachments: [file] };
    const state = { ...EMPTY_QUEUED_PROMPTS, queued: { outside: [item] } };
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, state, new Set());
    const restored = loadQueuedPrompts().queued.outside![0]!;
    expect(restored).toEqual(item);
    const edited = editQueuedMessage(restored, `Look again\n![attachment](${image})\nAttached file: /work/other.txt`);
    expect(edited.imageAttachments).toEqual([image]);
    expect(edited.textAttachments).toBeUndefined();
  });
  it("reads back every session's queue in order with its attachments and retry identity", () => {
    const values = stubSessionStorage();
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, waiting, new Set());
    expect([...values.keys()].sort()).toEqual([`${KEY}session-1`, `${KEY}session-2`]);
    expect(loadQueuedPrompts()).toEqual(waiting);
  });

  it("keeps a handed-off prompt out of the queue, under its ids, and brings it back", () => {
    stubSessionStorage();
    const sent = handOffQueuedPrompt(waiting, "session-1", "q-1", ids);
    expect(sent.queued["session-1"]?.map((item) => item.id)).toEqual(["q-2", "q-3"]);
    expect(sent.sending["session-1"]).toEqual({ id: "q-1", text: "Second message", ...ids });
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, sent, new Set());
    const restored = loadQueuedPrompts();
    expect(restored).toEqual(sent);
    // Nothing else goes out for that session until the hand-off settles.
    expect(heldQueuedSessions(restored).has("session-1")).toBe(true);
    expect(nextQueuedPrompt(restored.queued, new Set(), () => false, heldQueuedSessions(restored)))
      .toEqual({ sessionId: "session-2", prompt: { id: "q-4", text: "Other chat" } });
  });

  it("forgets a hand-off once Core has that exact message", () => {
    const values = stubSessionStorage();
    const sent = handOffQueuedPrompt(waiting, "session-1", "q-1", ids);
    expect(settleQueuedPrompt(sent, "session-1", "client-other")).toBe(sent);
    const settled = settleQueuedPrompt(sent, "session-1", "client-1");
    expect(settled.sending).toEqual({});
    saveQueuedPrompts(sent, settled, new Set());
    expect(loadQueuedPrompts().sending).toEqual({});
    saveQueuedPrompts(settled, EMPTY_QUEUED_PROMPTS, new Set());
    expect(values.size).toBe(0);
  });

  it("reads nothing from missing, malformed or unavailable storage", () => {
    const values = stubSessionStorage();
    expect(loadQueuedPrompts()).toEqual(EMPTY_QUEUED_PROMPTS);
    values.set(`${KEY}session-3`, "{not json");
    values.set(`${KEY}session-1`, JSON.stringify({
      queued: [{ id: "q-1", text: "Kept" }, { id: 7, text: "Dropped" }, { id: "q-2" }, null],
      sending: { id: "q-9", text: "No message id", operationId: "op-9" },
      paused: "whenever",
    }));
    values.set(`${KEY}session-2`, JSON.stringify("garbage"));
    values.set("agenc-desktop:other", JSON.stringify({ queued: [{ id: "x", text: "Not a queue" }] }));
    expect(loadQueuedPrompts()).toEqual({
      ...EMPTY_QUEUED_PROMPTS,
      queued: { "session-1": [{ id: "q-1", text: "Kept" }] },
    });
    vi.stubGlobal("window", {
      sessionStorage: {
        get length(): number { throw Error("Storage unavailable"); },
        key: () => { throw Error("Storage unavailable"); },
        getItem: () => { throw Error("Storage unavailable"); },
        setItem: () => { throw Error("Storage unavailable"); },
        removeItem: () => { throw Error("Storage unavailable"); },
      },
    });
    expect(loadQueuedPrompts()).toEqual(EMPTY_QUEUED_PROMPTS);
    expect(() => saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, waiting, new Set())).not.toThrow();
  });
});

describe("a failed storage write", () => {
  it("leaves nothing stored for that session, so a reload cannot send it again", () => {
    // Storage is full exactly when the hand-off is written.
    const values = stubSessionStorage((_key, value) => value.includes('"sending"'));
    const memoryOnly = new Set<string>();
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, waiting, memoryOnly);
    const sent = handOffQueuedPrompt(waiting, "session-1", "q-1", ids);
    saveQueuedPrompts(waiting, sent, memoryOnly);

    expect(memoryOnly).toEqual(new Set(["session-1"]));
    expect(values.has(`${KEY}session-1`)).toBe(false);
    expect(values.has(`${KEY}session-2`)).toBe(true);
    // Before, the entry still held the prompt as unsent, under no id.
    expect(loadQueuedPrompts().queued["session-1"]).toBeUndefined();
    expect(loadQueuedPrompts().sending["session-1"]).toBeUndefined();

    // From then on that session lives in memory only; the others still save.
    const settled = withQueued(settleQueuedPrompt(sent, "session-1", "client-1"), {
      ...sent.queued,
      "session-2": [...(sent.queued["session-2"] ?? []), { id: "q-5", text: "More" }],
    });
    saveQueuedPrompts(sent, settled, memoryOnly);
    expect(values.has(`${KEY}session-1`)).toBe(false);
    expect(loadQueuedPrompts().queued["session-2"]?.map((item) => item.id)).toEqual(["q-4", "q-5"]);
  });
});

describe("where a handed-off prompt stands", () => {
  const sent = { id: "q-1", text: "Second message", ...ids };

  it("waits while Desktop has only reserved the turn, even after it answered", () => {
    expect(resolveHandOff(submitted(), sent)).toBe("pending");
    expect(resolveHandOff(turnState(submitted()), sent)).toBe("pending");
    expect(coreHasPrompt(submitted(), "client-1")).toBe(false);
  });

  it("counts it delivered once Core runs it or its row is committed", () => {
    expect(resolveHandOff(turnState(submitted(), "turn-1"), sent)).toBe("delivered");
    expect(resolveHandOff(hydrated([{ id: "m-1", text: "Second message", clientMessageId: "client-1" }]), sent)).toBe("delivered");
    const completed = reduceSessionProjection(submitted(), {
      type: "turn_result", operationId: "op-1", receivedAt: 2,
      result: { stopReason: "completed", exitCode: 0, finalMessage: "Done" },
    });
    expect(resolveHandOff(completed, sent)).toBe("delivered");
  });

  it("knows it never arrived when its turn ended without Core's turn id", () => {
    const failed = reduceSessionProjection(turnState(submitted()), {
      type: "turn_error", operationId: "op-1", clientMessageId: "client-1",
      message: "Core could not start the turn", receivedAt: 2,
    });
    expect(resolveHandOff(failed, sent)).toBe("failed");
    const rejected = reduceSessionProjection(submitted(), {
      type: "admission_failed", operationId: "op-1", message: "Daemon offline", failedAt: 2,
    });
    expect(resolveHandOff(rejected, sent)).toBe("failed");
    const stopped = reduceSessionProjection(turnState(submitted()), {
      type: "turn_result", operationId: "op-1", receivedAt: 2,
      result: { stopReason: "stopped", exitCode: 130, finalMessage: "" },
    });
    expect(resolveHandOff(stopped, sent)).toBe("stopped");
    // A failure after Core took it is the turn's, not the hand-off's.
    const lateFailure = reduceSessionProjection(turnState(submitted(), "turn-1"), {
      type: "turn_error", operationId: "op-1", turnId: "turn-1", message: "Provider returned 503", receivedAt: 2,
    });
    expect(resolveHandOff(lateFailure, sent)).toBe("delivered");
  });

  it("has nothing to go on when no turn of its own is known", () => {
    expect(resolveHandOff(undefined, sent)).toBe("pending");
    expect(resolveHandOff(hydrated([]), sent)).toBe("unknown");
  });
});

describe("a prompt that never reached Core", () => {
  const sent = handOffQueuedPrompt(waiting, "session-1", "q-1", ids);

  it("goes back to the head of its queue, held, under the message id it was sent with", () => {
    const failed = reduceSessionProjection(submitted(), {
      type: "admission_failed", operationId: "op-1", message: "Daemon offline", failedAt: 2,
    });
    const retry = retryItemFor(failed, "client-1");
    expect(retry).toMatchObject({ kind: "user", id: "user-client-1", clientMessageId: "client-1", delivery: "failed" });
    const returned = returnQueuedPrompt(sent, "session-1", "client-1", { hold: "failed", ...(retry ? { retryItem: retry } : {}) });
    expect(returned.sending).toEqual({});
    expect(returned.paused).toEqual({ "session-1": "failed" });
    expect(returned.queued["session-1"]?.[0]).toEqual({
      id: "q-1", text: "Second message", clientMessageId: "client-1", retryItem: retry,
    });
    expect(returned.queued["session-1"]?.map((item) => item.id)).toEqual(["q-1", "q-2", "q-3"]);
    expect(returnQueuedPrompt(sent, "session-1", "client-other")).toBe(sent);
  });

  it("goes behind the prompt Steer chose to send, without a hold", () => {
    const returned = returnQueuedPrompt(sent, "session-1", "client-1", { behindHead: true });
    expect(returned.queued["session-1"]?.map((item) => item.id)).toEqual(["q-2", "q-1", "q-3"]);
    expect(returned.paused).toEqual({});
  });

  it("is dropped from a held queue once the transcript shows Core had it", () => {
    const returned = returnQueuedPrompt(sent, "session-1", "client-1", { hold: "unverified" });
    const unseen = dropDeliveredPrompts(returned, "session-1", hydrated([]));
    expect(unseen).toBe(returned);
    const seen = dropDeliveredPrompts(returned, "session-1",
      hydrated([{ id: "m-1", text: "Second message", clientMessageId: "client-1" }]));
    expect(seen.queued["session-1"]?.map((item) => item.id)).toEqual(["q-2", "q-3"]);
  });
});

describe("Stop holds the queue", () => {
  it("holds a stopped session's prompts, across a reload, until the user resumes", () => {
    stubSessionStorage();
    const paused = pauseQueuedPrompts(waiting, "session-1", "stop");
    expect(paused.paused).toEqual({ "session-1": "stop" });
    const idle = () => false;
    expect(nextQueuedPrompt(paused.queued, new Set(), idle, heldQueuedSessions(paused)))
      .toEqual({ sessionId: "session-2", prompt: { id: "q-4", text: "Other chat" } });
    const onlyStopped = withQueued(paused, { "session-1": paused.queued["session-1"] ?? [] });
    expect(nextQueuedPrompt(onlyStopped.queued, new Set(), idle, heldQueuedSessions(onlyStopped))).toBeNull();

    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, onlyStopped, new Set());
    const reloaded = loadQueuedPrompts();
    expect(reloaded.paused).toEqual({ "session-1": "stop" });
    expect(nextQueuedPrompt(reloaded.queued, new Set(), idle, heldQueuedSessions(reloaded))).toBeNull();

    const resumed = resumeQueuedPrompts(reloaded, "session-1");
    expect(resumed.paused).toEqual({});
    expect(nextQueuedPrompt(resumed.queued, new Set(), idle, heldQueuedSessions(resumed)))
      .toEqual({ sessionId: "session-1", prompt: { id: "q-1", text: "Second message" } });
  });

  it("holds a prompt still on its way, and never an empty queue", () => {
    expect(pauseQueuedPrompts(EMPTY_QUEUED_PROMPTS, "session-1", "stop")).toBe(EMPTY_QUEUED_PROMPTS);
    const onItsWay = handOffQueuedPrompt(
      { ...EMPTY_QUEUED_PROMPTS, queued: { "session-1": [{ id: "q-1", text: "Second message" }] } },
      "session-1", "q-1", ids,
    );
    const held = pauseQueuedPrompts(onItsWay, "session-1", "stop");
    expect(held.paused).toEqual({ "session-1": "stop" });
    // The hold ends with what it held.
    expect(settleQueuedPrompt(held, "session-1", "client-1").paused).toEqual({});
    const paused = pauseQueuedPrompts(waiting, "session-2", "stop");
    expect(withQueued(paused, { ...paused.queued, "session-2": [] }).paused).toEqual({});
    expect(resumeQueuedPrompts(waiting, "session-2")).toBe(waiting);
  });

  it("keeps other holds, like a model switch, in the same blocklist", () => {
    const switching = new Set(["session-2"]);
    expect(heldQueuedSessions(waiting, switching).has("session-2")).toBe(true);
    expect(heldQueuedSessions(waiting, switching).has("session-1")).toBe(false);
  });
});

describe("a dead agent's recovery", () => {
  const replacement = { clientMessageId: "client-9", operationId: "op-9" };

  it("marks the prompt it carries, so a reload finds the recovery unfinished", () => {
    stubSessionStorage();
    const sent = handOffQueuedPrompt(waiting, "session-1", "q-1", ids);
    const carried = carryQueuedPrompt(sent, "session-1", "client-1");
    expect(carried.sending["session-1"]?.carried).toBe(true);
    expect(carryQueuedPrompt(carried, "session-1", "client-1")).toBe(carried);
    expect(carryQueuedPrompt(sent, "session-1", "client-other")).toBe(sent);
    // Given back when a resumed recovery will not carry it after all.
    expect(carryQueuedPrompt(carried, "session-1", "client-1", false).sending["session-1"]).toEqual(sent.sending["session-1"]);
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, carried, new Set());
    expect(loadQueuedPrompts().sending["session-1"]).toEqual(carried.sending["session-1"]);
    expect(heldQueuedSessions(carried).has("session-1")).toBe(true);
  });

  it("moves the hand-off, attachments and all, into the replacement in one change", () => {
    stubSessionStorage();
    const image = "/tmp/a.png";
    const sent = carryQueuedPrompt(
      handOffQueuedPrompt(waiting, "session-1", "q-2", ids),
      "session-1", "client-1",
    );
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, sent, new Set());
    const moved = transferQueuedPrompt(sent, "session-1", "client-1", "session-9", replacement);
    expect(moved.sending).toEqual({
      "session-9": {
        id: "q-2", text: `Look at this\n\n![attachment](${image})`, imageAttachments: [image], ...replacement,
      },
    });
    expect(moved.queued).toBe(sent.queued);
    saveQueuedPrompts(sent, moved, new Set());
    // A reload finds it in exactly one of the two sessions.
    const reloaded = loadQueuedPrompts();
    expect(reloaded.sending["session-1"]).toBeUndefined();
    expect(reloaded.sending["session-9"]).toEqual(moved.sending["session-9"]);
    expect(transferQueuedPrompt(sent, "session-1", "client-other", "session-9", replacement)).toBe(sent);
  });

  it("leaves the dead session's retry row and ids behind", () => {
    const sent = carryQueuedPrompt(
      handOffQueuedPrompt(waiting, "session-1", "q-3", { clientMessageId: "client-retry", operationId: "op-1" }),
      "session-1", "client-retry",
    );
    expect(transferQueuedPrompt(sent, "session-1", "client-retry", "session-9", replacement).sending["session-9"])
      .toEqual({ id: "q-3", text: "Retry this", ...replacement });
  });
});

describe("a transcript without message ids", () => {
  it("cannot confirm that Core never got a prompt", () => {
    expect(transcriptConfirmsMessages(hydrated([]))).toBe(true);
    const loading = reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "r-1" });
    const legacy = reduceSessionProjection(loading, {
      type: "hydrate_succeeded",
      requestId: "r-1",
      marks: [],
      snapshot: {
        schemaVersion: 1,
        sessionId: "session-1",
        entries: [{ id: "legacy:session-1:0", role: "user", text: "Second message" }],
      },
    });
    expect(resolveHandOff(legacy, { id: "q-1", text: "Second message", ...ids })).toBe("unknown");
    expect(transcriptConfirmsMessages(legacy)).toBe(false);
    expect(transcriptConfirmsMessages(createSessionProjection())).toBe(false);
  });
});

describe("deleting a session", () => {
  it("forgets its queue, its hand-off and its hold, and its saved entry", () => {
    const values = stubSessionStorage();
    const held = pauseQueuedPrompts(handOffQueuedPrompt(waiting, "session-1", "q-1", ids), "session-1", "stop");
    saveQueuedPrompts(EMPTY_QUEUED_PROMPTS, held, new Set());
    expect(values.has(`${KEY}session-1`)).toBe(true);
    const forgotten = forgetQueuedPrompts(held, "session-1");
    expect(forgotten).toEqual({ ...EMPTY_QUEUED_PROMPTS, queued: { "session-2": waiting.queued["session-2"] } });
    saveQueuedPrompts(held, forgotten, new Set());
    expect(values.has(`${KEY}session-1`)).toBe(false);
    expect(values.has(`${KEY}session-2`)).toBe(true);
    expect(forgetQueuedPrompts(forgotten, "session-1")).toBe(forgotten);
  });
});

describe("editing a queued prompt", () => {
  it("keeps the message id it was sent under only while the text is unchanged", () => {
    const item = { id: "q-1", text: "Second message", clientMessageId: "client-1" };
    expect(editQueuedMessage(item, "Second message")).toEqual(item);
    expect(editQueuedMessage(item, "A different message")).toEqual({ id: "q-1", text: "A different message" });
  });
});
