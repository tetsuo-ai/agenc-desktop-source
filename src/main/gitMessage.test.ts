import { afterEach, describe, expect, it, vi } from "vitest";

// The commit message draft's session request, with a fake Core that refuses to
// start it. No daemon, model or network.
const mocks = vi.hoisted(() => ({ spawnAgent: vi.fn(), protocol: "1.20.0" }));
vi.mock("../vendor/agenc-sdk/index.js", async original => ({
  ...await original<typeof import("../vendor/agenc-sdk/index.js")>(),
  resolveAgencHome: () => "/fixture/agenc",
  connect: async () => ({
    get negotiatedProtocolVersion() { return mocks.protocol; },
    spawnAgent: mocks.spawnAgent,
    request: async () => ({}), stopAgent: async () => {}, close: async () => {},
  }),
}));
import { writeGitMessage } from "./gitMessage.js";

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
afterEach(() => { Object.defineProperty(process, "platform", platform); });

async function draftEnvironment(env: NodeJS.ProcessEnv): Promise<Record<string, string>> {
  mocks.spawnAgent.mockRejectedValue(new Error("fixture Core refused the session"));
  await expect(writeGitMessage("diff --git a/x b/x", env, { DEEPSEEK_API_KEY: "fixture-key" })).rejects.toThrow("fixture Core refused");
  return mocks.spawnAgent.mock.calls[0]![0].envOverrides as Record<string, string>;
}

describe("the commit message draft's session environment", () => {
  it("hands a Core older than 1.21 the search path on Windows, where a copy of the environment spells it Path", async () => {
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    mocks.protocol = "1.20.0";
    expect(await draftEnvironment({ Path: "C:\\fixture\\node;C:\\Windows\\System32", SystemRoot: "C:\\Windows" }))
      .toEqual({ PATH: "C:\\fixture\\node;C:\\Windows\\System32", DEEPSEEK_API_KEY: "fixture-key" });
  });

  it("hands it PATH elsewhere, and a current Core only the credentials", async () => {
    mocks.protocol = "1.20.0";
    expect(await draftEnvironment({ PATH: "/fixture/node/bin:/usr/bin", Path: "/not/this" }))
      .toEqual({ PATH: "/fixture/node/bin:/usr/bin", DEEPSEEK_API_KEY: "fixture-key" });
    mocks.spawnAgent.mockClear();
    mocks.protocol = "1.21.0";
    expect(await draftEnvironment({ PATH: "/fixture/node/bin:/usr/bin" })).toEqual({ DEEPSEEK_API_KEY: "fixture-key" });
  });

  it("runs on the provider that has a key, not Core's default Grok", async () => {
    mocks.spawnAgent.mockClear();
    mocks.protocol = "1.21.0";
    await draftEnvironment({ PATH: "/usr/bin" });
    expect(mocks.spawnAgent.mock.calls[0]![0]).toMatchObject({ provider: "deepseek" });
  });
});
