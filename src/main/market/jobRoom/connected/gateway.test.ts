import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it.each([
  ["claude", 200],
  ["codex", 400],
] as const)("%s checks routing, credentials, framing and size before relay", (driver, betaStatus) => {
  const fixture = resolve("tests/fixtures/room-agent/gateway.py");
  const output = execFileSync("python3", ["-I", fixture, driver], { encoding: "utf8" });
  const expected = [200, 400, 400, 400, 400, 400, betaStatus, 400, 400];
  expect(JSON.parse(output)).toEqual(expected.map(status => [status, status === 200 ? 1 : 0]));
});
