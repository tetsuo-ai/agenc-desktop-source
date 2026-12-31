import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createPublicCatalogClient } from "./marketFind.js";

// As in the installed app: its RunAsNode fuse is off, and Electron then refuses every fork.
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  fork: () => { throw new Error("child_process.fork() is not supported when the runAsNode fuse is disabled; use utilityProcess.fork() instead"); },
}));

/**
 * 0.1.18: Hire on Real money said "Public search is unavailable" in the released app. The public discovery was forked on
 * Electron's own Node (20), and the wallet bundle loads node:sqlite, which that Node does not have: it died at load. It now
 * runs on the Node it is given, the one the wallet itself runs on.
 */
describe("the public catalog's Node", () => {
  it("starts the wallet's public discovery on the Node it is given, which can load node:sqlite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-catalog-node-"));
    const stub = join(dir, "service.mjs");
    // Like the wallet bundle: node:sqlite at the top, then one answer per question.
    writeFileSync(stub, 'import "node:sqlite";\n' +
      "process.on(\"message\", (m) => process.send({ id: m.id, page: { services: [], total: 0, node: process.execPath, env: process.env, args: process.argv.slice(2) } }));\n");
    const cache = join(dir, "public settlements.json");
    const client = createPublicCatalogClient(stub, process.execPath, undefined, cache);
    try {
      const page = await client.search({ limit: 1 } as Parameters<typeof client.search>[0]) as unknown as { node: string; env: NodeJS.ProcessEnv };
      expect(page.node).toBe(process.execPath);
      expect(page).toMatchObject({ args: ["public-discovery", "--file", cache] });
      // The bundle is one file. These keep its WebSocket library (ws) from looking for add-ons around it.
      expect(page.env).toMatchObject({ WS_NO_BUFFER_UTIL: "1", WS_NO_UTF_8_VALIDATE: "1" });
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
