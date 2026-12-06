/**
 * The first load of a freshly installed model, and what it is allowed to mean.
 *
 * The probe is the first time the model is loaded at all, so it is also the
 * only point before the app switches over where "this model cannot run here"
 * can be seen. Reading every failure as "no native tool calls" hid exactly
 * that, and reading a probe that could not run as "capable" claimed a model
 * was running when nothing had loaded it.
 */
import { describe, expect, it } from "vitest";

import { probeToolCalling } from "../src/main/localModels.js";
import { LOCAL_MODEL_CONTEXT_TOKENS } from "../src/shared/localModels.js";

function answering(
  status: number,
  body: unknown,
  seen: { body?: Record<string, unknown> } = {},
): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    seen.body = JSON.parse(String(init.body)) as Record<string, unknown>;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

describe("probing a freshly installed model", () => {
  it("loads the model at the context the app will use", async () => {
    // A load at Ollama's default 4,096 tokens can succeed where the app's
    // 32,768 does not, and the first chat would then reload it anyway.
    const seen: { body?: Record<string, unknown> } = {};
    await probeToolCalling("qwen3:8b", {
      fetchImpl: answering(200, { message: { tool_calls: [{ function: { name: "calc" } }] } }, seen),
    });
    expect(seen.body?.["options"]).toEqual({ num_ctx: LOCAL_MODEL_CONTEXT_TOKENS });
  });

  it("reports a structured tool call", async () => {
    const result = await probeToolCalling("qwen3:8b", {
      fetchImpl: answering(200, { message: { tool_calls: [{ function: { name: "calc" } }] } }),
    });
    expect(result).toEqual({ kind: "tools" });
  });

  it("reports a reply without one", async () => {
    // Measured on this machine: qwen2.5-coder:7b wrote the call into content.
    const result = await probeToolCalling("qwen2.5-coder:7b", {
      fetchImpl: answering(200, { message: { content: '{"name":"calc","arguments":{"expr":"2+2"}}' } }),
    });
    expect(result).toEqual({ kind: "no-tools" });
  });

  it("confirms plain generation after a template refuses tools", async () => {
    const requests: Record<string, unknown>[] = [];
    const result = await probeToolCalling("llama2:7b", {
      fetchImpl: (async (_url: string, init: RequestInit) => {
        requests.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return requests.length === 1
          ? new Response(JSON.stringify({ error: "llama2:7b does not support tools" }), { status: 400 })
          : new Response(JSON.stringify({ message: { content: "4" } }), { status: 200 });
      }) as unknown as typeof fetch,
    });
    expect(result).toEqual({ kind: "no-tools" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).not.toHaveProperty("tools");
    expect(requests[1]?.["options"]).toEqual({ num_ctx: LOCAL_MODEL_CONTEXT_TOKENS });
  });

  it("does not treat a tools refusal as a successful load when plain generation fails", async () => {
    let calls = 0;
    const result = await probeToolCalling("llama2:7b", {
      fetchImpl: (async () => {
        calls += 1;
        return new Response(JSON.stringify(calls === 1
          ? { error: "llama2:7b does not support tools" }
          : { error: "model requires more system memory" }), { status: calls === 1 ? 400 : 500 });
      }) as unknown as typeof fetch,
    });
    expect(result).toEqual({ kind: "load-failed", reason: "model requires more system memory" });
  });

  it("counts a thinking model's reasoning or generated tokens as a load", async () => {
    // deepseek-r1:7b answers with message.thinking apart from message.content.
    const thinkingOnly = await probeToolCalling("deepseek-r1:7b", {
      fetchImpl: answering(200, { message: { content: "", thinking: "2 plus 2 is 4." }, done: true }),
    });
    expect(thinkingOnly).toEqual({ kind: "no-tools" });
    const tokensOnly = await probeToolCalling("deepseek-r1:7b", {
      fetchImpl: answering(200, { message: { content: "" }, done: true, eval_count: 12 }),
    });
    expect(tokensOnly).toEqual({ kind: "no-tools" });
    const nothing = await probeToolCalling("deepseek-r1:7b", {
      fetchImpl: answering(200, { message: { content: "" }, done: true, eval_count: 0 }),
    });
    expect(nothing).toEqual({ kind: "unknown" });
  });

  it("reports a model that could not load, with Ollama's reason", async () => {
    const result = await probeToolCalling("deepseek-r1:7b-qwen-distill-fp16", {
      fetchImpl: answering(500, {
        error: "model requires more system memory (15.2 GiB) than is available (11.8 GiB)",
      }),
    });
    expect(result).toEqual({
      kind: "load-failed",
      reason: "model requires more system memory (15.2 GiB) than is available (11.8 GiB)",
    });
  });

  it("still reports a failed load when the body says nothing useful", async () => {
    const result = await probeToolCalling("qwen3:8b", {
      fetchImpl: (async () => new Response("not json", { status: 500 })) as unknown as typeof fetch,
    });
    expect(result).toEqual({ kind: "load-failed", reason: "Ollama answered HTTP 500" });
  });

  it("says it does not know when the probe itself could not run", async () => {
    // Not "capable": nothing loaded, so nothing can be claimed about it.
    const result = await probeToolCalling("qwen3:8b", {
      fetchImpl: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });
    expect(result).toEqual({ kind: "unknown" });
  });
});
