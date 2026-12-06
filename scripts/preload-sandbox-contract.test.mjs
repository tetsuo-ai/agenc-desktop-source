/**
 * The main window renders with `sandbox: true`. A sandboxed preload may only
 * reach Electron's own module; any Node builtin or npm package reaching it,
 * directly or through `src/shared`, throws at preload load. The window then
 * comes up blank with no bridge and no error the user can act on, which is a
 * silent, total failure. This bundles the real preload entry the way the app
 * builds it and asserts that surface, so the regression cannot land unseen.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Production builds the preload with electron-vite's externalizeDepsPlugin,
 * which leaves every package.json dependency as a runtime require. Bundling
 * them instead would inline a forbidden import and let it pass: a preload that
 * imports zod compiles to `require("zod")` in the real output, which a
 * sandboxed preload cannot load. Externalize exactly what production does.
 */
async function productionExternals() {
  const manifest = JSON.parse(await readFile(join(repoRoot, "package.json"), "utf8"));
  return ["electron", ...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})];
}

async function bundlePreload() {
  const result = await build({
    entryPoints: [join(repoRoot, "src/preload/index.ts")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "node20",
    external: await productionExternals(),
    logLevel: "silent",
  });
  return result.outputFiles[0].text;
}

/** Every module name the bundle asks for at runtime. */
function requiredModules(code) {
  const names = new Set();
  for (const match of code.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
    names.add(match[1]);
  }
  return names;
}

test("the preload bundle requires nothing but electron", async () => {
  const modules = requiredModules(await bundlePreload());
  assert.deepEqual(
    [...modules].sort(),
    ["electron"],
    "A sandboxed preload cannot require anything else. Move the dependency behind an IPC call in src/main instead.",
  );
});

test("the preload bundle reaches no Node builtin", async () => {
  const code = await bundlePreload();
  const forbidden = [
    "node:fs", "node:path", "node:os", "node:child_process", "node:crypto",
    "node:buffer", "node:util", "node:stream", "node:net", "node:http",
    "fs", "path", "os", "child_process", "crypto", "buffer", "stream", "net",
  ];
  const found = forbidden.filter((name) =>
    new RegExp(`require\\(\\s*["']${name.replace("/", "\\/")}["']\\s*\\)`).test(code),
  );
  assert.deepEqual(found, [], `A sandboxed preload cannot use Node builtins. Found: ${found.join(", ")}`);
});

test("the preload bundle does not rely on Node globals a sandbox withholds", async () => {
  const code = await bundlePreload();
  // Electron does provide Buffer, setImmediate and a trimmed process in a
  // sandboxed preload. Module-scope paths are what it withholds.
  for (const global of ["__dirname", "__filename"]) {
    assert.equal(
      new RegExp(`(^|[^\\w.$])${global}\\b`).test(code),
      false,
      `A sandboxed preload has no ${global}.`,
    );
  }
});

test("the main window asks for a sandboxed renderer", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(join(repoRoot, "src/main/index.ts"), "utf8");
  assert.match(
    source,
    /sandbox: true,/,
    "The main window must keep sandbox: true; this test exists to protect that.",
  );
  assert.equal(
    /sandbox: false/.test(source),
    false,
    "No window in src/main/index.ts may opt out of the sandbox.",
  );
});
