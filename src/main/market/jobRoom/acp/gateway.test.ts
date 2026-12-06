import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
it("rejects extra authority headers and rewritten targets for every native gateway", () => {
  const file = resolve("tests/fixtures/room-acp/gateway.py");
  expect(execFileSync("python3", ["-I", file], { encoding: "utf8", timeout: 10000 })).toBe("");
}, 15000);
