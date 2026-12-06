import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;

test("the catalog check runs the pin and manifest consistency test and cannot pass on zero tests", () => {
  assert.match(scripts["check:agent-room-pins"], /vitest run src\/main\/market\/agentRoomImages\.test\.ts/);
  assert.match(scripts["check:agent-room-pins"], /loads all fourteen seller manifests/);
  assert.doesNotMatch(scripts["check:agent-room-pins"], /passWithNoTests/);
});

test("every release build runs the catalog check before it builds or packages anything", () => {
  const builds = Object.keys(scripts).filter((name) => /^dist(:|$)/.test(name) && name !== "dist:mac:installer" || name === "snap:prepare");
  assert.ok(builds.length >= 6, builds.join(","));
  for (const name of builds) {
    const steps = scripts[name].split("&&").map((s) => s.trim());
    const gate = steps.findIndex((s) => s === "npm run check:agent-room-pins");
    assert.ok(gate >= 0, `${name} lacks the catalog check`);
    assert.ok(steps.findIndex((s) => /build:job-room|job-room:prepare|build-distribution|electron-vite/.test(s)) > gate, `${name} builds before the check`);
  }
});
