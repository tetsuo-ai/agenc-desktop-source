import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { paidAgentStore, paidLoginCurrent, PAID_AGENT_FILE } from "../../paidAgent.js";
import { roomAcpSession } from "./session.js";
import { verifyAcpLogin } from "./verification.js";
import { acpProxy } from "./proxy.js";
import { acpProfiles, chatPath, gatewayHost } from "./profiles.js";

const fake = "standin-R2-10000001";
it("restores a saved claim identity under a fresh selection epoch", () => {
  const dir = mkdtempSync(join(tmpdir(), "saved-profile-"));
  const seal = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (s: Buffer) => s.toString(),
  };
  try {
    const store = paidAgentStore(dir, seal);
    store.save("grok", fake);
    const version = store.roomLogin()!.version;
    const epoch = readFileSync(join(dir, PAID_AGENT_FILE + ".epoch"), "utf8");
    store.save("hermes", "standin-Hermes-20000002");
    paidAgentStore(dir, seal).save("grok", undefined);
    expect(store.roomLogin()!.version).toBe(version);
    expect(paidLoginCurrent(dir, version!, epoch)).toBe(false);
    expect(paidLoginCurrent(dir, version!)).toBe(true);
    expect(readFileSync(join(dir, PAID_AGENT_FILE + ".epoch"), "utf8")).not.toBe(epoch);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("carries the approved duration out of the permission frame", () => {
  const take = vi.fn(() => true);
  const s = roomAcpSession("grok", "Test", () => 180, take);
  s.start();
  s.receive({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 1 } });
  s.receive({ jsonrpc: "2.0", id: 2, result: { sessionId: "s" } });
  const ask = (timeout: unknown) =>
    s.receive({
      jsonrpc: "2.0",
      id: 9,
      method: "session/request_permission",
      params: {
        sessionId: "s",
        options: [{ kind: "allow_once", optionId: "once" }],
        toolCall: {
          kind: "execute",
          toolCallId: "call",
          _meta: { "x.ai/tool": { version: 1, name: "run_terminal_command" } },
          rawInput: { command: "pwd", timeout, variant: "Bash", is_background: false },
        },
      },
    });
  expect(ask("1000").send).toMatchObject({ result: { outcome: { outcome: "cancelled" } } });
  expect(take).not.toHaveBeenCalled();
  const result = ask(1000);
  expect(result.send).toMatchObject({ result: { outcome: { outcome: "selected" } } });
  expect(take).toHaveBeenCalledWith("call", "pwd", 1000);
});
it("refuses a Google generation restriction even when counting is permitted", async () => {
  const send: typeof fetch = async (url) =>
    String(url).endsWith(":countTokens")
      ? Response.json({ totalTokens: 1 })
      : Response.json({ error: { status: "PERMISSION_DENIED" } }, { status: 403 });
  expect(await verifyAcpLogin("antigravity", fake, send)).not.toBe("ok");
});
it("checks the selection lease between the invalid control and the seller's request", async () => {
  const stop = new AbortController();
  let sellerPosts = 0;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models")) {
      const id = acpProfiles.opencode.model;
      return Response.json({ opencode: { models: { [id]: { id } } } });
    }
    if (new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid") {
      stop.abort();
      return Response.json({}, { status: 401 });
    }
    sellerPosts++;
    return Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  const result = await verifyAcpLogin("opencode", fake, send, {
    signal: stop.signal,
    current: () => !stop.signal.aborted,
  });
  expect(sellerPosts).toBe(0);
  expect(result).toBe("unavailable");
});
it.each([
  ["ENOTFOUND", "getaddrinfo", true],
  ["ECONNRESET", "read", false],
] as const)(
  "restores both holds only when the transport proves no request left (%s)",
  async (code, syscall, restored) => {
    const record = vi.fn(),
      usage = vi.fn();
    const send: typeof fetch = async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(), { code, syscall, hostname: "api.x.ai" }),
      });
    };
    const p = acpProxy("grok", fake, 600, new AbortController().signal, send, {
      recordUsage: usage,
      meter: { tokens: 9, calls: 1, record },
    });
    expect(
      (
        await p.request({
          method: "POST",
          host: gatewayHost,
          path: chatPath,
          authorization: "Bearer room-placeholder",
          body: { model: acpProfiles.grok.model, messages: [{ role: "user", content: "Hi" }] },
        })
      ).status,
    ).toBe(502);
    expect(record).toHaveBeenLastCalledWith(restored ? 9 : 1000000, 2);
    expect(usage).toHaveBeenLastCalledWith(restored ? 0 : null);
  },
);

it("distinguishes a missing xAI entitlement from a temporary lookup failure", async () => {
  const info = {
    api_key_disabled: false,
    api_key_blocked: false,
    team_blocked: false,
    acls: ["api-key:model:*"],
  };
  expect(await verifyAcpLogin("grok", fake, async () => Response.json(info))).toBe("missing-entitlement");
  expect(await verifyAcpLogin("grok", fake, async () => Response.json({}, { status: 503 }))).toBe(
    "unavailable",
  );
});
it("refuses Google before a counted estimate can authorize spending beyond the claim", async () => {
  const send = vi.fn(async () => Response.json({ totalTokens: 1 }));
  const p = acpProxy("antigravity", fake, 100, new AbortController().signal, send);
  await p.request({
    method: "POST",
    host: gatewayHost,
    path: "/v1beta/models/gemini-3.8-flash:generateContent",
    authorization: "room-placeholder",
    body: { contents: [{ parts: [{ text: "hello" }] }] },
  });
  expect(send).not.toHaveBeenCalled();
});

it.each(["antigravity", "antigravity-business"] as const)(
  "checks %s generation permission without model input",
  async (id) => {
    const credential =
      id === "antigravity"
        ? fake
        : "vertex." +
          Buffer.from(
            JSON.stringify({ access: fake, project: "test-project", expires: Date.now() + 600000 }),
          ).toString("base64url");
    const calls: string[] = [];
    const send: typeof fetch = async (url, init) => {
      expect(String(url)).toContain("gemini-3.8-flash:generateContent");
      expect(init?.body).toBe("{}");
      const headers = new Headers(init?.headers);
      const auth = headers.get("x-goog-api-key") ?? headers.get("authorization")!;
      calls.push(auth);
      return auth.includes("room-verification-invalid")
        ? Response.json({}, { status: 403 })
        : Response.json(
            { error: { status: "INVALID_ARGUMENT", message: "contents are required" } },
            { status: 400 },
          );
    };
    expect(await verifyAcpLogin(id, credential, send)).toBe("ok");
    expect(calls).toHaveLength(2);
  },
);
