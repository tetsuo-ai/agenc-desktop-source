import { monotonicMs } from "../claimClock.js";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { takeClaimReservation } from "../connected/claimSpend.js";
import { expect, it, vi } from "vitest";
import { acpProxy } from "./proxy.js";
import { acpProfiles, chatPath, gatewayHost, geminiPath } from "./profiles.js";

// This stand-in enforces a smaller input limit than the public Google model.
vi.mock("./googleLimits.js", () => ({googleLimits:{input:32768,output:65536}, CALL_TOKEN_CEILING:1_000_000, googleInputCap:32768, googleCallTokens:32768+65536}));

const key = "fake-acp-only-for-priced-requests";
const session = new AbortController().signal;
const chat = {
  method: "POST",
  host: gatewayHost,
  authorization: "Bearer room-placeholder",
  path: chatPath,
  body: { model: acpProfiles.grok.model, messages: [{ role: "user", content: "Hello" }] },
};
const google = {
  method: "POST",
  host: gatewayHost,
  authorization: "room-placeholder",
  path: geminiPath + ":generateContent",
  body: { contents: [{ role: "user", parts: [{ text: "A greeting" }] }] },
};
const response = (usage: unknown, text = "Welcome") =>
  Response.json({
    choices: [{ finish_reason: "stop", message: { role: "assistant", content: text } }],
    usage,
  });
const used = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 150000 };

it.each([
  "//v1/chat/completions",
  "/v1/chat/completions/",
  "/v1/chat/completions?other",
  "https://elsewhere.example/v1/chat/completions",
])("checks the entire request target %s", async (path) => {
  const send = vi.fn();
  expect((await acpProxy("grok", key, 700, session, send).request({ ...chat, path })).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});
it("refuses model overrides and hosted tools before a request", async () => {
  const send = vi.fn();
  for (const body of [
    { ...chat.body, model: "other" },
    { ...chat.body, tools: [{ type: "web_search" }] },
    { ...chat.body, service_tier: "priority" },
  ])
    expect((await acpProxy("grok", key, 700, session, send).request({ ...chat, body })).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});
it("keeps remaining money and both counters across retries", async () => {
  const send = vi.fn(async () => response(used));
  const run = (tokens: number, calls: number, cents: number) =>
    acpProxy("grok", key, cents, session, send, { meter: { tokens, calls, record: vi.fn() } }).request(chat);
  expect((await run(0, 64, 700)).status).toBe(403);
  expect((await run(500001, 0, 700)).status).toBe(502);
  expect((await run(0, 0, 599)).status).toBe(502);
  expect(send).not.toHaveBeenCalled();
  const proxy = acpProxy("grok", key, 600, session, send);
  expect((await proxy.request(chat)).status).toBe(200);
  expect((await proxy.request(chat)).status).toBe(502);
  expect(send).toHaveBeenCalledTimes(1);
});
it("keeps unknown use reserved and blocks another call", async () => {
  const record = vi.fn(),
    money = vi.fn(),
    send = vi.fn(async () => response({}));
  const proxy = acpProxy("grok", key, 750, session, send, {
    meter: { tokens: 4, calls: 2, record },
    recordUsage: money,
  });
  expect((await proxy.request(chat)).status).toBe(502);
  expect(money.mock.calls).toEqual([[null]]);
  expect(record.mock.calls).toEqual([
    [4, 3],
    [1000000, 3],
  ]);
  expect((await proxy.request(chat)).status).toBe(403);
  expect(send).toHaveBeenCalledTimes(1);
});
it("checks claim expiry and login replacement before posting, including during reservation", async () => {
  const send = vi.fn();
  expect(
    (await acpProxy("grok", key, 750, session, send, { deadline: monotonicMs() - 1 }).request(chat)).status,
  ).toBe(403);
  let current = true;
  const reset = vi.fn((v: number | null) => {
    if (v === null) current = false;
  });
  expect(
    (
      await acpProxy("grok", key, 750, session, send, { current: () => current, recordUsage: reset }).request(
        chat,
      )
    ).status,
  ).toBe(502);
  expect(reset.mock.calls).toEqual([[null], [0]]);
  expect(send).not.toHaveBeenCalled();
});
it("cancels an active fetch and never shows a provider error body", async () => {
  const stop = new AbortController();
  let started!: () => void;
  const begun = new Promise<void>((resolve) => {
    started = resolve;
  });
  const send = vi.fn<typeof fetch>(async (_url, init) => {
    started();
    return await new Promise<Response>((_, reject) =>
      init!.signal!.addEventListener("abort", () => reject(new Error(key)), { once: true }),
    );
  });
  const proxy = acpProxy("grok", key, 750, stop.signal, send);
  const running = proxy.request(chat);
  await begun;
  expect((await proxy.request(chat)).status).toBe(403);
  stop.abort();
  expect(await running).toMatchObject({ status: 502, body: expect.not.stringContaining(key) });
});
it("counts Gemini thinking, rebuilds the request, and refuses tool surcharges", async () => {
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith(":countTokens")
      ? Response.json({ totalTokens: 140 })
      : Response.json({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Welcome" }] } }],
          usageMetadata: {
            promptTokenCount: 135,
            candidatesTokenCount: 8,
            thoughtsTokenCount: 15,
            totalTokenCount: 158,
          },
        }),
  );
  const proxy = acpProxy("antigravity", key, 75, session, send);
  expect(
    (await proxy.request({ ...google, body: { ...google.body, tools: [{ googleSearch: {} }] } })).status,
  ).toBe(403);
  expect((await proxy.request(google)).status).toBe(200);
  expect(send.mock.calls.map(([url]) => url)).toEqual([
    acpProfiles.antigravity.url,
  ]);
  const post = send.mock.calls[0]![1]!;
  expect(post.headers).toMatchObject({ "x-goog-api-key": key });
  expect(JSON.parse(String(post.body))).toMatchObject({
    generationConfig: { candidateCount: 1, maxOutputTokens: 8192 },
  });
  expect(proxy.costUsd()).toBe((135 * 15000 + 23 * 75000) / 10000000000);
  expect(proxy.matchesAnswer("Welcome")).toBe(true);
  expect(proxy.matchesAnswer("made up by agent")).toBe(false);
});
it("refuses an unavailable Google grant and a provider-rejected login", async () => {
  const send = vi.fn(async () => new Response(key, { status: 401 })),
    refused = vi.fn();
  expect((await acpProxy("antigravity-business", key, 750, session, send).request(google)).status).toBe(403);
  const proxy = acpProxy("grok", key, 750, session, send, { onLoginRefused: refused });
  expect((await proxy.request(chat)).body).not.toContain(key);
  expect(refused).toHaveBeenCalledTimes(1);
  expect(proxy.loginRefused()).toBe(true);
});

it("keeps Gemini signatures on the host when the same command occurs twice", async () => {
  const { geminiCommands } = await import("./geminiCommand.js");
  const { geminiInput } = await import("./gemini.js");
  const commands = geminiCommands();
  const issue = (id: string) =>
    commands.propose(
      {
        thoughtSignature: "fake-private-provider-signature-" + id,
        functionCall: { id, name: "run_command", args: { CommandLine: "pwd" } },
      },
      (cmd) => cmd,
    );
  const first = issue("first"),
    second = issue("second");
  expect(first.ticket.command).not.toBe(second.ticket.command);
  expect(JSON.stringify(first.part)).not.toContain("private-provider");
  const parts = [first, second].flatMap(({ part }) => [
    { role: "model", parts: [part] },
    { role: "model", parts: [{ functionResponse: { name: "run_command", response: { output: "/work" } } }] },
  ]);
  const data = geminiInput({ contents: parts }, commands);
  expect(data.contents[0]!.parts[0]).toMatchObject({
    thoughtSignature: "fake-private-provider-signature-first",
  });
  expect(data.contents[1]).toMatchObject({
    role: "user",
    parts: [{ functionResponse: { id: "first", name: "run_command" } }],
  });
  expect(data.contents[2]!.parts[0]).toMatchObject({
    thoughtSignature: "fake-private-provider-signature-second",
  });
});

it("carries unknown usage from one wallet round into the next", async () => {
  const root = mkdtempSync(join(tmpdir(), "acp-ledger-"));
  const reserve = () => {
    const claim = roomClaim(root, 750, 1500);
    writeFileSync(join(dirname(claim.receipt), "budget"), "1500");
    return takeClaimReservation(claim, 750);
  };
  try {
    const first = reserve();
    try {
      const proxy = acpProxy("grok", key, 750, session, async () => response({}), {
        meter: first.meter,
        recordUsage: first,
      });
      expect((await proxy.request(chat)).status).toBe(502);
    } finally {
      first.close();
    }
    const next = reserve(),
      send = vi.fn();
    try {
      expect(next.meter).toMatchObject({ calls: 1, tokens: 1000000 });
      expect(
        (
          await acpProxy("grok", key, 750, session, send, { meter: next.meter, recordUsage: next }).request(
            chat,
          )
        ).status,
      ).toBe(403);
      expect(send).not.toHaveBeenCalled();
    } finally {
      next.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("accepts xAI's usage field names and refuses conflicting token counts", async () => {
  const run = (usage: object) =>
    acpProxy("grok", key, 750, session, async () => response(usage)).request(chat);
  const usage = { input_tokens: 3, output_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 1500 };
  expect((await run(usage)).status).toBe(200);
  expect((await run({ ...usage, prompt_tokens: 4 })).status).toBe(502);
});

it("keeps a partial credential match across a correction and a host clock change", async () => {
  const root = mkdtempSync(join(tmpdir(),"acp-reflection-"));
  const clock = vi.spyOn(Date,"now").mockReturnValue(0);
  const deadline = monotonicMs() + 60000;
  try {
    const statuses: number[] = [];
    for (const part of [key.slice(0,15),key.slice(15)]) {
      const claim = roomClaim(root,750,1500);
      writeFileSync(join(dirname(claim.receipt),"budget"),"1500");
      const record = takeClaimReservation(claim,750);
      try {
        const proxy = acpProxy("grok",key,750,session,async()=>response(used,part),{
          deadline, meter:record.meter, recordUsage:record
        });
        statuses.push((await proxy.request(chat)).status);
      } finally { record.close(); }
    }
    // The partial match survives the new claim execution, so the completing piece is withheld.
    expect(statuses.at(-1)).toBe(502);
  } finally { clock.mockRestore(); rmSync(root,{recursive:true,force:true}); }
});
