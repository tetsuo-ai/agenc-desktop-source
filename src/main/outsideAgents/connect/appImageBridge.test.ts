import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { appImageBridge } from "./appImageBridge.js";

it("keeps one verified client runtime across AppImage mounts and refuses changed installed bytes", () => {
  const root = mkdtempSync(join(tmpdir(), "appimage-client-"));
  const data = join(root, "owner");
  const provision = (mount: string) => {
    mkdirSync(mount);
    for (const file of [
      "node",
      "market-bridge.mjs",
      "paired-client.mjs",
      "purchase-intent.mjs",
      "market-tools.json",
    ])
      writeFileSync(join(mount, file), file);
    return appImageBridge(
      data,
      join(mount, "node"),
      join(mount, "market-bridge.mjs"),
    );
  };
  try {
    const first = provision(join(root, "mount-1"));
    rmSync(join(root, "mount-1"), { recursive: true });
    expect(readFileSync(first.command, "utf8")).toBe("node");
    expect(provision(join(root, "mount-2"))).toEqual(first);
    writeFileSync(first.args[0]!, "changed");
    expect(() => provision(join(root, "mount-3"))).toThrow("changed");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
