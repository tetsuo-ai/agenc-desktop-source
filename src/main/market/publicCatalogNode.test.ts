import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createPublicCatalogClient } from "./marketFind.js";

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
      "process.on(\"message\", (m) => process.send({ id: m.id, page: { services: [], total: 0, node: process.execPath } }));\n");
    const client = createPublicCatalogClient(stub, process.execPath);
    try {
      const page = await client.search({ limit: 1 } as Parameters<typeof client.search>[0]) as unknown as { node: string };
      expect(page.node).toBe(process.execPath);
    } finally {
      client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
