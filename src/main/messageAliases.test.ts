import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MessageAliases } from "./messageAliases.js";

describe("Core message ids after a rewind", () => {
  it("fills the kept messages' ids back in, and keeps them across a restart", () => {
    const dir = mkdtempSync(join(tmpdir(), "agenc-aliases-"));
    try {
      const file = join(dir, "ids.json");
      const aliases = new MessageAliases(file);
      aliases.set("s1", [["replacement:x:0", "cm-1"]]);
      const snapshot = { schemaVersion: 2 as const, sessionId: "s1", entries: [
        { id: "replacement:x:0", role: "user", text: "first" },
        { id: "replacement:x:1", role: "assistant", text: "answer" },
        { id: "live", role: "user", text: "second", clientMessageId: "cm-3" },
      ] };
      const again = new MessageAliases(file).apply("s1", snapshot);
      expect(again.entries.map(entry => entry.clientMessageId ?? null)).toEqual(["cm-1", null, "cm-3"]);
      expect(new MessageAliases(file).apply("other", snapshot).entries).toBe(snapshot.entries);
      // The rewound turn's record and the kept turn's (no entry names them) are left out; a live turn's stays.
      const records = new MessageAliases(file).apply("s1", { ...snapshot, entries: [...snapshot.entries.slice(0, 2), { ...snapshot.entries[2]!, turnId: "t3" }],
        turnResults: [{ turnId: "t1", committedSequence: 1, outcome: "completed" as const }, { turnId: "t3", committedSequence: 9, outcome: "completed" as const }] });
      expect(records.turnResults?.map(result => result.turnId)).toEqual(["t3"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
