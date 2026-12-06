import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { composerFileScore, searchComposerFiles } from "./composerFiles.js";

for (const git of [false, true]) {
  it(`lists fuzzy project files with nested ignores (${git ? "git" : "plain folder"})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "composer-files-"));
    try {
      if (git) execFileSync("git", ["init", "--quiet", root]);
      for (const dir of ["src", "src/nested", "node_modules", "vendor", ".agenc", ".ssh"]) await mkdir(join(root, dir), { recursive: true });
      for (const name of ["src/Composer.tsx", "src/nested/a.ts", "src/nested/keep.ts", "space name.ts", "ignored.log", "node_modules/huge.js", "vendor/huge.js", ".agenc/private", ".ssh/secret", ".env.local"]) {
        await writeFile(join(root, name), "fixture");
      }
      await writeFile(join(root, ".gitignore"), "*.log\n");
      await writeFile(join(root, "src/nested/.gitignore"), "*.ts\n!keep.ts\n");
      if (git) execFileSync("git", ["-C", root, "add", "src/Composer.tsx"]);
      const result = await searchComposerFiles(root, "");
      expect(result.paths).toContain("space name.ts");
      expect(result.paths).toContain("src/nested/keep.ts");
      expect(result.paths).not.toContain("src/nested/a.ts");
      for (const hidden of ["ignored.log", "node_modules/huge.js", "vendor/huge.js", ".agenc/private", ".ssh/secret", ".env.local"]) expect(result.paths).not.toContain(hidden);
      expect((await searchComposerFiles(root, "cmp tsx")).paths).toEqual([]);
      expect((await searchComposerFiles(root, "cmptsx")).paths).toEqual(["src/Composer.tsx"]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
}

describe("file ranking and bounds", () => {
  it("prioritizes exact basenames and skips nonmatches", () => {
    expect(composerFileScore("src/app.ts", "app.ts")).toBeLessThan(composerFileScore("src/my-app.ts", "app.ts")!);
    expect(composerFileScore("src/Composer.tsx", "cptsx")).not.toBeNull();
    expect(composerFileScore("src/app.ts", "zz")).toBeNull();
  });
  it("caps results, rejects invalid roots and oversized queries", async () => {
    const root = await mkdtemp(join(tmpdir(), "composer-bounds-"));
    try {
      for (let i = 0; i < 60; i++) await writeFile(join(root, `file-${i}.ts`), "");
      const result = await searchComposerFiles(root, "file");
      expect(result.paths).toHaveLength(30);
      expect(result.limited).toBe(true);
      await expect(searchComposerFiles("relative", "a")).rejects.toThrow();
      await expect(searchComposerFiles(root, "a".repeat(257))).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
