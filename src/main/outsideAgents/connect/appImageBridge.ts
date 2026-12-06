import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { BridgeCommand } from "../harnesses.js";

/** Paths inside an AppImage mount disappear on exit. The paired client's stdio
 * runtime stays in the owner's profile so the same config can reconnect. */
export function appImageBridge(
  userData: string,
  node: string,
  bridge: string,
): BridgeCommand {
  const names = [
    "market-bridge.mjs",
    "paired-client.mjs",
    "purchase-intent.mjs",
    "market-tools.json",
  ];
  const contents = [
    { name: "node", bytes: readFileSync(node) },
    ...names.map((name) => ({
      name,
      bytes: readFileSync(join(dirname(bridge), name)),
    })),
  ];
  const digest = createHash("sha256");
  for (const { name, bytes } of contents)
    digest.update(name).update(createHash("sha256").update(bytes).digest());
  const root = join(userData, "market-client-runtime");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const destination = join(root, digest.digest("hex"));
  const temp = join(root, ".install-" + randomUUID());
  mkdirSync(temp, { mode: 0o700 });
  try {
    for (const { name, bytes } of contents)
      writeFileSync(join(temp, name), bytes, {
        flag: "wx",
        mode: name === "node" ? 0o700 : 0o600,
      });
    try {
      renameSync(temp, destination);
    } catch (error) {
      if (
        !["ENOTEMPTY", "EEXIST"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      for (const { name, bytes } of contents)
        if (!readFileSync(join(destination, name)).equals(bytes))
          throw new Error(
            "Pairing stopped because the saved client runtime changed.",
          );
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  return {
    command: join(destination, "node"),
    args: [join(destination, "market-bridge.mjs")],
    env: {},
  };
}
