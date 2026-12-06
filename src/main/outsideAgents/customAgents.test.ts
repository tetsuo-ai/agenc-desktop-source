import { mkdtempSync, rmSync, writeFileSync , realpathSync} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newerThanTested } from "../../shared/agentVersions.js";
import { CustomAgents } from "./customAgents.js";
import { chatArgs, detectHarness, HARNESSES, isHarnessId } from "./harnesses.js";
import { deniedPaths } from "./confinement.js";

let dir: string;
const id = "acp:Local Peer";
// macOS hands out /var/folders/... for temp folders, which is /private/var/... once resolved.
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "custom-acp-"))); });
afterEach(() => { delete HARNESSES[id]; rmSync(dir, { recursive: true, force: true }); });

describe("registered ACP commands", () => {
  it("persists literal arguments and uses the project wall on every launch", async () => {
    const path = join(dir, "agents.json");
    new CustomAgents(path).register({ name: "Local Peer", command: `"${process.execPath}" "with spaces" '$value' ""` });
    delete HARNESSES[id];
    new CustomAgents(path);
    expect(isHarnessId(id)).toBe(true);
    expect(chatArgs(id)).toEqual(["with spaces", "$value", ""]);
    expect(HARNESSES[id]).toMatchObject({ route: "acp", writes: "project", ownHome: [], binary: process.execPath });
    const probe = vi.fn();
    expect(await detectHarness(id, {}, probe)).toMatchObject({ installed: true, path: process.execPath, version: null });
    expect(probe).not.toHaveBeenCalled();
    expect(deniedPaths({ harness: id, home: dir, userDataPath: join(dir, "profile"), walletSocketDir: dir }))
      .toContain(join(dir, ".codex"));
  });
  it("rejects duplicate names, malformed quoting and relative executables", () => {
    const registry = new CustomAgents(join(dir, "agents.json"));
    for (const name of ["AgenC", "Codex", "../local", ""]) expect(() => registry.register({ name, command: "node" })).toThrow();
    for (const command of ["../node", "./tool", "node '", ""]) expect(() => registry.register({ name: "Local Peer", command })).toThrow();
    expect(isHarnessId(id)).toBe(false);
  });
  it("preserves an unreadable registry", () => {
    const path = join(dir, "agents.json");
    writeFileSync(path, "{");
    expect(() => new CustomAgents(path).register({ name: "Local Peer", command: "node" })).toThrow("read saved agents");
  });
  it("marks only a CLI newer than its tested upper bound", () => {
    expect(newerThanTested("codex", "codex-cli 0.170.0")).toEqual({ newerThanTested: "0.169.0" });
    expect(newerThanTested("codex", "codex-cli 0.169.0")).toEqual({});
    expect(newerThanTested("codex", "0.99.9")).toEqual({});
    expect(newerThanTested("codex", null)).toEqual({});
    expect(newerThanTested(id, "2.0.0")).toEqual({});
  });
});
