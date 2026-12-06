import { describe, expect, it } from "vitest";
import { createSellerEnv } from "../market/hostLogin/shellEnv.js";
import { watchShellRead } from "./outsideAgentsBoot.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("the Agent list is told when the login-shell read ends (L11-1)", () => {
  it("calls back once for a read that ends, ready or failed, and survives a throwing callback", async () => {
    const failed = createSellerEnv({ shell: "/nonexistent/sh", own: () => ({}) as NodeJS.ProcessEnv });
    let told = 0;
    watchShellRead(failed, () => { told += 1; });
    watchShellRead(failed, () => { throw new Error("window closed"); });
    await failed.start();
    expect(told).toBe(1);
  });
  it("is wired from the launcher to the window, the preload and the picker", () => {
    const read = (path: string) => readFileSync(join(__dirname, path), "utf8");
    expect(read("outsideAgentsBoot.ts")).toContain("watchShellRead(sellerShellEnv, parts.agentsChanged)");
    expect(read("../index.ts")).toContain('agentsChanged: () => sendToMainWindow("agenc:outsideAgentsChanged", null)');
    expect(read("../../preload/index.ts")).toContain('ipcRenderer.on("agenc:outsideAgentsChanged"');
    expect(read("../../renderer/src/components/AgentPicker.tsx")).toContain("window.agenc.onOutsideAgentsChanged?.(() => invalidateAgentList())");
  });
});
