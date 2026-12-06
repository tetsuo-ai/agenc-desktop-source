import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { load } from "js-yaml";

import {
  BUNDLE_RECORD,
  REPO_ROOT,
  collectPackages,
  productionDependencies,
  readBundleRecord,
  writeLegalNotices,
} from "./write-legal-notices.mjs";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const MIT = (holder) => `MIT License\n\nCopyright (c) 2026 ${holder}\n\nPermission is hereby granted, free of charge.\n`;

function write(root, path, content) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

function scratch(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-legal-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** One vite target's output and the record electron.vite.config.ts writes beside it. */
function bundle(root, target, files, record = {}) {
  const hashes = {};
  for (const [name, content] of Object.entries(files)) {
    write(root, `out/${target}/${name}`, content);
    hashes[name] = sha256(content);
  }
  write(root, `out/${target}/${BUNDLE_RECORD}`, JSON.stringify({ schemaVersion: 1, packages: [], virtual: [], outside: [], assets: {}, files: hashes, ...record }));
}

function pkg(root, path, manifest, files = {}) {
  write(root, `${path}/package.json`, JSON.stringify(manifest));
  for (const [name, content] of Object.entries(files)) write(root, `${path}/${name}`, content);
  return join(root, path);
}

/** A repository after a vite build: its own legal files, packages, out/ and Electron's licenses. */
function project(t) {
  const root = scratch(t);
  write(root, "package.json", JSON.stringify({ name: "agenc-desktop", version: "9.9.9" }));
  write(root, "LICENSE", "# AgenC Desktop License\n");
  write(root, "EULA.md", "# AgenC Desktop End User License\n");
  write(root, "NOTICE.md", "# AgenC Desktop notices\n");
  write(root, "src/vendor/agenc-sdk/LICENSE", MIT("tetsuo-ai"));
  write(root, "src/vendor/agenc-wallet/LICENSE", MIT("Tetsuo AI"));
  write(root, "src/renderer/assets/fonts/Inter-OFL.txt", "Copyright 2016 The Inter Project Authors\n");
  write(root, "node_modules/electron/dist/LICENSE", MIT("Electron contributors"));
  write(root, "node_modules/electron/dist/LICENSES.chromium.html", "<html>Chromium</html>\n");
  const shipped = {
    alpha: pkg(root, "node_modules/alpha", { name: "alpha", version: "1.0.0", license: "MIT" }, { LICENSE: MIT("Alpha") }),
    beta: pkg(root, "node_modules/beta", { name: "beta", version: "2.0.0", license: "ISC" }),
    // The same text as alpha's, so it is printed once for both.
    gamma: pkg(root, "node_modules/alpha/node_modules/gamma", { name: "gamma", version: "3.0.0", license: "MIT" }, { "LICENSE.md": MIT("Alpha") }),
    native: pkg(root, "node_modules/native", { name: "native", version: "4.0.0", license: "MIT" },
      { LICENSE: MIT("Native"), "deps/vendored/LICENSE": "Vendored code license\n", "node_modules/inner/LICENSE": "Not this package's\n" }),
  };
  pkg(root, "node_modules/react", { name: "react", version: "19.0.0", license: "MIT" }, { LICENSE: MIT("Meta") });
  pkg(root, "node_modules/vite", { name: "vite", version: "5.4.0", license: "MIT" }, { "LICENSE.md": MIT("Vite") });
  bundle(root, "main", { "index.js": "main();\n" });
  bundle(root, "preload", { "index.cjs": "preload();\n" });
  bundle(root, "renderer", { "index.html": "<html></html>\n", "assets/index-1.js": "react();\n", "assets/Inter-1.woff2": "font" }, {
    packages: ["node_modules/react"],
    virtual: ["vite/preload-helper.js"],
    assets: { "assets/Inter-1.woff2": ["src/renderer/assets/fonts/InterVariable.woff2"] },
  });
  // What electron-builder's node-dep-tree answers: a flat list, with conflicting versions nested.
  const dependencies = [
    { name: "alpha", version: "1.0.0", dir: shipped.alpha, conflictDependency: [{ name: "gamma", version: "3.0.0", dir: shipped.gamma }] },
    { name: "beta", version: "2.0.0", dir: shipped.beta },
    { name: "native", version: "4.0.0", dir: shipped.native },
  ];
  return { root, dependencies };
}

test("the legal folder holds the repository's files, Electron's and every shipped package's licenses", async (t) => {
  const { root, dependencies } = project(t);
  const result = await writeLegalNotices({ root, dependencies, requireElectronNotices: true });
  const legal = join(root, "build/legal");
  assert.deepEqual(readdirSync(legal).sort(), [
    "EULA.txt", "Inter-OFL.txt", "LICENSE.txt", "LICENSES.chromium.html", "NOTICE.txt", "THIRD-PARTY-LICENSES.txt",
    "agenc-core-LICENSE.txt", "agenc-wallet-LICENSE.txt", "electron-LICENSE.txt",
  ]);
  assert.equal(readFileSync(join(legal, "LICENSE.txt"), "utf8"), "# AgenC Desktop License\n");
  assert.equal(readFileSync(join(legal, "EULA.txt"), "utf8"), "# AgenC Desktop End User License\n");
  assert.equal(readFileSync(join(legal, "electron-LICENSE.txt"), "utf8"), MIT("Electron contributors"));
  const text = readFileSync(join(legal, "THIRD-PARTY-LICENSES.txt"), "utf8");
  assert.deepEqual(result.packages.map((entry) => `${entry.name}@${entry.version}`),
    ["alpha@1.0.0", "beta@2.0.0", "gamma@3.0.0", "native@4.0.0", "react@19.0.0", "vite@5.4.0"]);
  assert.match(text, /^AgenC Desktop 9\.9\.9: third-party software$/m);
  assert.match(text, /^Packages \(6\):$/m);
  assert.match(text, /^ {2}beta 2\.0\.0: ISC \(no license file in the package\)$/m);
  assert.match(text, /^alpha 1\.0\.0 \(LICENSE\):\ngamma 3\.0\.0 \(LICENSE\.md\):\n={80}\n\nMIT License\n\nCopyright \(c\) 2026 Alpha$/m);
  assert.equal(text.split("Copyright (c) 2026 Alpha").length, 2, "a text several packages carry is printed once");
  assert.match(text, /^native 4\.0\.0 \(deps\/vendored\/LICENSE\):$/m);
  assert.doesNotMatch(text, /Not this package's/, "a package's own node_modules are other packages");
  assert.match(text, /^vite 5\.4\.0 \(LICENSE\.md\):$/m, "a bundled helper module counts for the package it comes from");
  assert.equal(result.thirdPartyBytes, Buffer.byteLength(text));
});

test("a package with neither a license field nor a license file stops the build, and so does UNLICENSED", (t) => {
  const root = scratch(t);
  const bare = pkg(root, "node_modules/bare", { name: "bare", version: "1.0.0" });
  const closed = pkg(root, "node_modules/closed", { name: "closed", version: "1.0.0", license: "UNLICENSED" }, { LICENSE: "All rights reserved.\n" });
  const fine = pkg(root, "node_modules/fine", { name: "fine", version: "1.0.0", licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] });
  assert.throws(() => collectPackages([bare, fine]), /no license field and no license file.*: bare@1\.0\.0$/);
  assert.throws(() => collectPackages([closed]), /closed@1\.0\.0/);
  assert.equal(collectPackages([fine])[0].license, "(MIT OR Apache-2.0)");
});

test("out/ must be the build its record describes", async (t) => {
  const { root, dependencies } = project(t);
  write(root, "out/renderer/assets/index-1.js", "changed();\n");
  await assert.rejects(writeLegalNotices({ root, dependencies }), /out\/renderer is not the build its bundled-packages\.json describes \(changed: assets\/index-1\.js\)/);
  write(root, "out/renderer/assets/index-1.js", "react();\n");
  write(root, "out/renderer/assets/late.js", "late();\n");
  await assert.rejects(writeLegalNotices({ root, dependencies }), /not in the record: assets\/late\.js/);
  rmSync(join(root, "out/renderer/assets/late.js"));
  rmSync(join(root, "out/main", BUNDLE_RECORD));
  await assert.rejects(writeLegalNotices({ root, dependencies }), /out\/main\/bundled-packages\.json is missing/);
  assert.equal(existsSync(join(root, "build/legal")), false, "nothing is written when the build cannot be described");
});

test("code bundled from outside any package, an unknown generated module and a font without a license stop the build", async (t) => {
  const { root, dependencies } = project(t);
  bundle(root, "main", { "index.js": "main();\n" }, { outside: ["/elsewhere/lib.js"] });
  await assert.rejects(writeLegalNotices({ root, dependencies }), /neither in this repository nor in an npm package.*\/elsewhere\/lib\.js/);
  bundle(root, "main", { "index.js": "main();\n" }, { virtual: ["mystery-helper.js"] });
  await assert.rejects(writeLegalNotices({ root, dependencies }), /cannot attribute to a package: mystery-helper\.js/);
  bundle(root, "main", { "index.js": "main();\n", "Mystery.ttf": "font" }, { assets: { "Mystery.ttf": ["src/renderer/assets/fonts/Mystery.ttf"] } });
  await assert.rejects(writeLegalNotices({ root, dependencies }), /is the font src\/renderer\/assets\/fonts\/Mystery\.ttf, and no license is known for it/);
});

test("Electron's licenses are required for a packed build and optional by hand", async (t) => {
  const { root, dependencies } = project(t);
  rmSync(join(root, "node_modules/electron/dist/LICENSES.chromium.html"));
  await assert.rejects(writeLegalNotices({ root, dependencies, requireElectronNotices: true }), /node_modules\/electron\/dist has no LICENSES\.chromium\.html/);
  const lines = [];
  const result = await writeLegalNotices({ root, dependencies, log: (line) => lines.push(line) });
  assert.ok(result.files.includes("electron-LICENSE.txt") && !result.files.includes("LICENSES.chromium.html"));
  assert.ok(lines.some((line) => line.includes("has no LICENSES.chromium.html")));
});

test("the production packages are electron-builder's own list: dependencies, never devDependencies", async () => {
  const folders = (await productionDependencies(REPO_ROOT)).map((folder) => folder.slice(REPO_ROOT.length + 1).split("\\").join("/"));
  for (const name of ["zod", "node-pty", "electron-updater", "@modelcontextprotocol/sdk"]) assert.ok(folders.includes(`node_modules/${name}`), name);
  for (const name of ["react", "vite", "electron", "electron-builder", "typescript"]) assert.ok(!folders.includes(`node_modules/${name}`), name);
});

test("every packed build writes the legal folder and ships it as Resources/legal", () => {
  const config = load(readFileSync(join(REPO_ROOT, "electron-builder.yml"), "utf8"));
  assert.equal(config.beforePack, "scripts/electron-builder-before-pack.cjs");
  assert.ok(config.extraResources.some((entry) => entry.from === "build/legal" && entry.to === "legal"));
  assert.ok(config.files.includes("!out/*/bundled-packages.json"));
  assert.equal(config.nsis.license, "EULA.md");
  const hook = readFileSync(join(REPO_ROOT, "scripts/electron-builder-before-pack.cjs"), "utf8");
  assert.match(hook, /await writeLegalNotices\(context\);\n\};/);
  assert.match(hook, /requireElectronNotices: context\.electronPlatformName === "darwin"/);
  const vite = readFileSync(join(REPO_ROOT, "electron.vite.config.ts"), "utf8");
  for (const target of ["main", "preload", "renderer"]) assert.match(vite, new RegExp(`plugins: \\[[^\\]]*\\b${target}\\.plugin\\]`));
  assert.match(vite, /worker: \{ plugins: \(\) => \[renderer\.worker\] \}/);
  assert.match(readFileSync(join(REPO_ROOT, ".gitignore"), "utf8"), /^build\/legal\/$/m);
});

test("readBundleRecord names what the vite build of this checkout bundled, when it is built", { skip: !existsSync(join(REPO_ROOT, "out", "renderer", BUNDLE_RECORD)) && "out/ is not built" }, () => {
  const renderer = readBundleRecord(REPO_ROOT, "renderer");
  assert.ok(renderer.packages.includes("node_modules/react"));
  assert.ok(renderer.packages.includes("node_modules/vite"));
});
