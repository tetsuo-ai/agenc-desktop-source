import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolvePackagedAgencHome,
  resolvePrivateCoreRuntime,
} from "./privateCoreRuntime.js";

const roots: string[] = [];

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

function sha(path: string) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function privateCoreFixture() {
  const resourcesPath = mkdtempSync(join(tmpdir(), "agenc-private-resolver-"));
  roots.push(resourcesPath);
  const root = join(resourcesPath, "agenc-core");
  const files = {
    agenc: "node_modules/@tetsuo-ai/runtime/bin/agenc",
    node: "node_modules/.agenc-node/bin/node",
    runtimePackage: "node_modules/@tetsuo-ai/runtime/package.json",
    runtimeVersion: "node_modules/@tetsuo-ai/runtime/dist/VERSION",
    runtimeEntry: "node_modules/@tetsuo-ai/runtime/dist/bin/agenc.js",
    runtimeMain: "node_modules/@tetsuo-ai/runtime/dist/bin/agenc-main.js",
    nodeIdentity: "node_modules/.agenc-node/identity.json",
  };
  for (const path of Object.values(files)) mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, files.agenc), "#!/usr/bin/env node\n", { mode: 0o755 });
  writeFileSync(join(root, files.node), "private-node\n", { mode: 0o755 });
  chmodSync(join(root, files.node), 0o755);
  writeFileSync(join(root, files.runtimePackage), '{"version":"0.17.0"}\n');
  writeFileSync(
    join(root, files.runtimeVersion),
    '{"commit":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","runtimeVersion":"0.17.0"}\n',
  );
  writeFileSync(join(root, files.runtimeEntry), "import './agenc-main.js';\n");
  writeFileSync(join(root, files.runtimeMain), "export {};\n");
  writeFileSync(join(root, files.nodeIdentity), '{"nodeVersion":"v26.5.0"}\n');
  const integrity = [
    files.agenc,
    files.runtimePackage,
    files.runtimeVersion,
    files.runtimeEntry,
    files.runtimeMain,
    files.nodeIdentity,
  ].map((path) => ({
    path,
    sha256: sha(join(root, path)),
    bytes: statSync(join(root, path)).size,
  }));
  writeFileSync(
    join(root, "runtime-manifest.json"),
    `${JSON.stringify({
      schemaVersion: 1,
      runtimeVersion: "0.17.0",
      platform: "darwin",
      arch: "arm64",
      sha256: "a".repeat(64),
      sourceCommit: "b".repeat(40),
      bins: { agenc: files.agenc, node: files.node },
      integrity,
    })}\n`,
  );
  return { resourcesPath, root, files };
}

describe("resolvePrivateCoreRuntime", () => {
  it("returns undefined when no private runtime is present for development", () => {
    const resourcesPath = mkdtempSync(join(tmpdir(), "agenc-private-resolver-empty-"));
    roots.push(resourcesPath);
    expect(resolvePrivateCoreRuntime({ resourcesPath, platform: "darwin", arch: "arm64" }))
      .toBeUndefined();
  });

  it("resolves the architecture-specific packaged launch contract", () => {
    const fixture = privateCoreFixture();
    const contract = resolvePrivateCoreRuntime({
      resourcesPath: fixture.resourcesPath,
      platform: "darwin",
      arch: "arm64",
    });
    expect(contract).toMatchObject({
      source: "packaged",
      runtimeVersion: "0.17.0",
      agencCommand: join(fixture.root, fixture.files.agenc),
      nodeCommand: join(fixture.root, fixture.files.node),
      pathEntries: [join(fixture.root, "node_modules/.agenc-node/bin")],
    });
  });

  it("fails closed when critical runtime bytes change", () => {
    const fixture = privateCoreFixture();
    writeFileSync(join(fixture.root, fixture.files.agenc), "tampered\n", { flag: "a" });
    expect(() => resolvePrivateCoreRuntime({
      resourcesPath: fixture.resourcesPath,
      platform: "darwin",
      arch: "arm64",
    })).toThrow(/integrity check failed/);
  });

  it("fails closed on an architecture mismatch", () => {
    const fixture = privateCoreFixture();
    expect(() => resolvePrivateCoreRuntime({
      resourcesPath: fixture.resourcesPath,
      platform: "darwin",
      arch: "x64",
    })).toThrow(/not darwin-x64/);
  });
});

describe("resolvePackagedAgencHome", () => {
  it("isolates a packaged install from the global CLI home", () => {
    expect(
      resolvePackagedAgencHome({
        isPackaged: true,
        userDataPath: "/profiles/AgenC",
      }),
    ).toBe(join("/profiles/AgenC", "core"));
  });

  it("preserves an explicit home and does nothing in development", () => {
    expect(
      resolvePackagedAgencHome({
        isPackaged: true,
        userDataPath: "/profiles/AgenC",
        configuredHome: "/tmp/hermetic-agenc",
      }),
    ).toBe("/tmp/hermetic-agenc");
    expect(
      resolvePackagedAgencHome({
        isPackaged: false,
        userDataPath: "/profiles/AgenC",
      }),
    ).toBeUndefined();
  });
});
