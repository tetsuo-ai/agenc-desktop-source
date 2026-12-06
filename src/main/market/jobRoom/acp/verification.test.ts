import { expect, it, vi } from "vitest";
import { acpProfiles } from "./profiles.js";
import { piProfiles } from "../pi/profiles.js";
import { verifyAcpLogin } from "./verification.js";

it("reads a bounded Nous catalog larger than a model reply", async () => {
  let padding = 576 * 1024;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models"))
      return Response.json({ data: [{ id: acpProfiles.hermes.model, description: "x".repeat(padding) }] });
    const denied = new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid";
    return denied
      ? Response.json({}, { status: 401 })
      : Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  expect(await verifyAcpLogin("hermes", "fake-nous-stand-in", send)).toBe("ok");
  padding = 2 * 1024 * 1024;
  expect(await verifyAcpLogin("hermes", "fake-nous-stand-in", send)).toBe("unavailable");
});

it("uses a single host session for the two OpenCode Go access checks", async () => {
  const sessions: (string | null)[] = [];
  const model = acpProfiles["opencode-go"].model;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models"))
      return Response.json({ "opencode-go": { models: { [model]: { id: model } } } });
    expect(String(url)).toBe(acpProfiles["opencode-go"].url);
    expect(init?.body).toBe("{}");
    const headers = new Headers(init?.headers);
    sessions.push(headers.get("x-opencode-session"));
    if (headers.get("user-agent") !== "AgenC-Desktop/1") return Response.json({}, { status: 403 });
    return sessions.length === 1
      ? Response.json({}, { status: 401 })
      : Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  expect(await verifyAcpLogin("opencode-go", "fake-go-model-key", send)).toBe("ok");
  expect(sessions[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(sessions[1]).toBe(sessions[0]);
});

it.each(["grok", "opencode", "opencode-go", "hermes", "antigravity"] as const)(
  "parks a refused %s login before signing",
  async (id) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
    expect(await verifyAcpLogin(id, "fake-example-model-key", send)).toBe("refused");
    expect(
      send.mock.calls.every(
        ([_, init]) => init?.redirect === "error" && init?.signal && init.credentials === "omit",
      ),
    ).toBe(true);
  },
);
it.each(["read only", "unknown model", "public validator", "unexpected success", "allowed"])(
  "checks OpenCode inference access and model membership for %s",
  async (mode) => {
    const id = "opencode",
      model = acpProfiles[id].model;
    const send = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/models"))
        return Response.json({
          opencode: { models: mode === "unknown model" ? {} : { [model]: { id: model } } },
        });
      expect(String(url)).toBe(acpProfiles[id].url);
      expect(init?.body).toBe("{}");
      const check = new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid";
      if (check && mode !== "public validator") return Response.json({}, { status: 401 });
      if (mode === "read only") return Response.json({}, { status: 403 });
      if (mode === "unexpected success") return Response.json({});
      return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
    });
    expect(await verifyAcpLogin(id, "fake-example-model-key", send)).toBe(
      mode === "allowed" ? "ok" : mode === "read only" ? "refused" : "unavailable",
    );
  },
);

const control = (init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  return headers.get("authorization") === "Bearer room-verification-invalid" || headers.get("x-api-key") === "room-verification-invalid";
};

it.each(["pi-openai", "pi-anthropic", "pi-opencode", "pi-opencode-go"] as const)(
  "parks a refused %s login before signing",
  async (id) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
    expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("refused");
    expect(send.mock.calls.every(([, init]) => init?.redirect === "error" && init?.credentials === "omit")).toBe(true);
  },
);

it.each(["pi-openai", "pi-anthropic"] as const)("checks the %s model before any inference call", async (id) => {
  const model = piProfiles[id].model;
  const urls: string[] = [];
  const send = vi.fn<typeof fetch>(async (url, init) => {
    urls.push(String(url));
    if (String(url).endsWith("/models/" + model)) return Response.json({ id: model });
    if (control(init)) return Response.json({}, { status: 401 });
    return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  });
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("ok");
  // Only the model route is read; an inference route sees an empty body and never a prompt.
  expect(send.mock.calls.every(([, init]) => init?.body === undefined || init.body === "{}")).toBe(true);
  expect(urls[0]).toContain("/models/" + model);
});

it.each(["pi-openai", "pi-anthropic"] as const)("parks a %s key without the model as missing entitlement", async (id) => {
  const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 404 }));
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("missing-entitlement");
});

it("rejects a Pi OpenAI route that answers a control key", async () => {
  const model = piProfiles["pi-openai"].model;
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/models/" + model) ? Response.json({ id: model }) : Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 }));
  expect(await verifyAcpLogin("pi-openai", "fake-pi-model-key", send)).toBe("unavailable");
});

it.each(["pi-opencode", "pi-opencode-go"] as const)("checks %s against the OpenCode catalog and chat route", async (id) => {
  const model = piProfiles[id].model;
  const key = id === "pi-opencode" ? "opencode" : "opencode-go";
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/models")) return Response.json({ [key]: { models: { [model]: { id: model } } } });
    expect(String(url)).toBe(piProfiles[id].url);
    if (control(init)) return Response.json({}, { status: 401 });
    return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  });
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("ok");
});
