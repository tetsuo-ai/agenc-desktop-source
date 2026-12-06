import { describe, expect, it, vi } from "vitest";

import {
  durableSessionId,
  isColdResumableSessionError,
  withSessionAliasing,
} from "../src/main/daemon.js";
import type { AgencClient } from "../src/vendor/agenc-sdk/index.js";

/**
 * Stands in for AgencClient's shape where it matters: state in NATIVE
 * private fields. Those are looked up by brand on the receiver, so a
 * wrapper that hands out itself as `this` makes every member throw.
 */
class FakeClient {
  #closed = false;
  readonly requests: Array<{ method: string; params?: unknown }> = [];
  readonly subscriptions: string[] = [];
  resumed: string | null = null;
  response: Record<string, unknown> = {};

  get daemonIdentity(): { readonly pid: number } {
    return this.#closed ? { pid: 0 } : { pid: 4242 };
  }

  async close(): Promise<void> {
    this.#closed = true;
  }

  get closed(): boolean {
    return this.#closed;
  }

  async request(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.requests.push({ method, params });
    return this.response;
  }

  async resumeSession(sessionId: string): Promise<{ sessionId: string }> {
    this.resumed = sessionId;
    return { sessionId };
  }

  onSessionNotification(sessionId: string, _listener: unknown): () => void {
    this.subscriptions.push(sessionId);
    return () => {};
  }
}

function wrap(
  fake: FakeClient,
  aliases: Record<string, string> = {},
): { client: AgencClient; fake: FakeClient } {
  const client = withSessionAliasing(
    fake as unknown as AgencClient,
    (sessionId) => aliases[sessionId] ?? sessionId,
  );
  return { client, fake };
}

const ALIAS = { "session_original": "conv-live" };

describe("session id aliasing at the daemon client boundary", () => {
  it("keeps native private members working through the wrapper", async () => {
    const fake = new FakeClient();
    const { client } = wrap(fake);
    // Regression: a `Reflect.get(target, prop, receiver)` fall-through made
    // these throw "cannot read private member", which silently skipped
    // daemon shutdown on quit and leaked every socket.
    expect(
      (client as unknown as { daemonIdentity: { pid: number } })
        .daemonIdentity.pid,
    ).toBe(4242);
    await expect(client.close()).resolves.toBeUndefined();
    expect(fake.closed).toBe(true);
  });

  it("sends the live id and answers with the caller's id", async () => {
    const fake = new FakeClient();
    fake.response = { sessionId: "conv-live", entries: [] };
    const { client } = wrap(fake, ALIAS);

    const result = await client.request(
      "session.transcript.v2" as never,
      { sessionId: "session_original" } as never,
    );

    expect(fake.requests[0]?.params).toMatchObject({ sessionId: "conv-live" });
    expect(result).toMatchObject({ sessionId: "session_original" });
  });

  it("leaves unaliased calls and non-session params untouched", async () => {
    const fake = new FakeClient();
    fake.response = { sessionId: "session_other" };
    const { client } = wrap(fake, ALIAS);

    await client.request("session.list" as never, { limit: 10 } as never);
    const untouched = await client.request(
      "session.snapshot" as never,
      { sessionId: "session_other" } as never,
    );

    expect(fake.requests[0]?.params).toEqual({ limit: 10 });
    expect(fake.requests[1]?.params).toEqual({ sessionId: "session_other" });
    expect(untouched).toMatchObject({ sessionId: "session_other" });
  });

  it("does not rewrite a returned id that was not the substitution", async () => {
    const fake = new FakeClient();
    // agent.create answers with the identity it just registered; rewriting
    // that would lose the very id the alias is about to be built from.
    fake.response = { sessionId: "conv-newly-created" };
    const { client } = wrap(fake, ALIAS);

    const created = await client.request(
      "agent.create" as never,
      { sessionId: "session_original" } as never,
    );

    expect(created).toMatchObject({ sessionId: "conv-newly-created" });
  });

  it("resumes and subscribes under the live id", async () => {
    const fake = new FakeClient();
    const { client } = wrap(fake, ALIAS);

    await client.resumeSession("session_original");
    client.onSessionNotification("session_original", vi.fn());

    expect(fake.resumed).toBe("conv-live");
    expect(fake.subscriptions).toEqual(["conv-live"]);
  });
});

describe("durableSessionId", () => {
  // The daemon mints a live-registry id per process and files the
  // conversation on disk under a durable thread id. Using the live id as the
  // conversation's identity meant every restart minted a new one: titles,
  // grouping, pinning and ordering were all stored against an id that did
  // not survive, and rows folded or swapped.
  it("resolves a live row to the conversation it belongs to", () => {
    expect(
      durableSessionId({ sessionId: "session_1a86f106-e76d", agentId: "conv-mtjdmlfc" }),
    ).toBe("conv-mtjdmlfc");
  });

  it("leaves an already-durable row alone, including a child of another thread", () => {
    // A persisted row carries its own durable id; its agentId may be the
    // placeholder or, for a spawned thread, its parent. Neither may rename it.
    expect(durableSessionId({ sessionId: "conv-mtjdmlfc", agentId: "agent_default" })).toBe(
      "conv-mtjdmlfc",
    );
    expect(durableSessionId({ sessionId: "conv-child", agentId: "conv-parent" })).toBe(
      "conv-child",
    );
    expect(durableSessionId({ sessionId: "conv-solo" })).toBe("conv-solo");
  });

  it("keeps the live id when there is nothing durable to use", () => {
    expect(durableSessionId({ sessionId: "session_abc", agentId: "agent_default" })).toBe(
      "session_abc",
    );
    expect(durableSessionId({ sessionId: "session_abc", agentId: "session_abc" })).toBe(
      "session_abc",
    );
    expect(durableSessionId({ sessionId: "session_abc" })).toBe("session_abc");
    expect(durableSessionId({ sessionId: "session_abc", agentId: "" })).toBe("session_abc");
  });
});

describe("cold-resumable daemon lifecycle errors", () => {
  it.each([
    "AGENT_NOT_FOUND",
    "SESSION_NOT_FOUND",
    "SESSION_CLOSED",
  ])("accepts the structured %s lifecycle code", (code) => {
    const error = Object.assign(new Error("daemon request failed"), {
      data: { code },
    });
    expect(isColdResumableSessionError(error)).toBe(true);
  });

  it("accepts the flattened recovered-runtime error used by older SDKs", () => {
    expect(
      isColdResumableSessionError(
        new Error(
          "AgenC daemon agent recovered without a live runtime: conv-test",
        ),
      ),
    ).toBe(true);
  });

  it("accepts recovered-runtime authority but not a globally absent runner", () => {
    expect(
      isColdResumableSessionError(
        Object.assign(
          new Error(
            "AgenC daemon agent recovered without a live runtime: conv-test",
          ),
          { data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" } },
        ),
      ),
    ).toBe(true);
    expect(
      isColdResumableSessionError(
        Object.assign(new Error("message.stream requires a background runner"), {
          data: { code: "BACKGROUND_RUNNER_UNAVAILABLE" },
        }),
      ),
    ).toBe(false);
  });

  it("does not retry unrelated provider or turn errors as cold resumes", () => {
    expect(isColdResumableSessionError(new Error("provider HTTP 401"))).toBe(
      false,
    );
    expect(
      isColdResumableSessionError(
        Object.assign(new Error("turn busy"), {
          data: { code: "TURN_IN_PROGRESS" },
        }),
      ),
    ).toBe(false);
  });
});
