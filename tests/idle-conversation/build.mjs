// A test-only Desktop entry. Compile the same Messages registration block as
// the app, without evaluating the rest of index.ts (daemon, Market, updates).
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import ts from "typescript";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const main = join(root, "src/main");

async function registration() {
  const path = join(main, "index.ts");
  const file = ts.createSourceFile(path, await readFile(path, "utf8"), ts.ScriptTarget.Latest);
  const blocks = [];
  function visit(node) {
    if (ts.isIfStatement(node) && node.expression.getText(file).includes("__ARC_PINS__") &&
        node.thenStatement.getText(file).includes("registerMessages(")) blocks.push(node.thenStatement.getText(file));
    ts.forEachChild(node, visit);
  }
  visit(file);
  assert.equal(blocks.length, 1, "Check the Messages startup block in src/main/index.ts");
  const imports = file.statements.filter(node => ts.isImportDeclaration(node) &&
    /^\.\/(messageSessions|messages\/window|idleEngine)\.js$/.test(node.moduleSpecifier.text));
  return `${imports.map(node => node.getText(file)).join("\n")}
    export function register({bridge, desktopControl, mainWindow, browserMcp, outsideChats,
      marketHost, sendToMainWindow = () => {}, desktopQuitting = false}, __ARC_PINS__)
      ${blocks[0]}`;
}

export async function buildDesktop(dir, { electron, smoke }) {
  const registrationSource = await registration();
  let model = false;
  const options = { bundle: true, logLevel: "warning", absWorkingDir: root };
  const compiled = await build({
    ...options, platform: "node", format: "cjs", entryPoints: [join(here, "desktop.mjs")],
    outfile: join(dir, "main/index.cjs"), metafile: true,
    define: { __ELECTRON_QA__: String(electron), __MESSAGES_RELEASE__: "false" },
    plugins: [{ name: "private-desktop", setup(b) {
      b.onResolve({ filter: /^qa:register$/ }, () => ({ path: "registration", namespace: "qa" }));
      b.onLoad({ filter: /.*/, namespace: "qa" }, () => ({ contents: registrationSource, resolveDir: main, loader: "ts" }));
      b.onResolve({ filter: /^electron$/ }, args => args.importer === join(here, "platform.mjs")
        ? { path: "electron", external: true } : { path: join(here, "platform.mjs") });
      b.onResolve({ filter: /\/(process|vault|connection|idleEngine)(\.[jt]s)?$/ }, args => {
        const path = resolve(args.resolveDir, args.path).replace(/\.[jt]s$/, "");
        if (path === join(main, "idleEngine")) model = true;
        else if (![join(main, "messages/process"), join(main, "messages/vault"), join(main, "messages/connection")].includes(path)) return;
        return { path: join(here, "fixture.mjs") };
      });
    } }],
  });
  const inputs = Object.keys(compiled.metafile.inputs);
  for (const required of ["messageSessions", "messages/window", "messages/agentReview", "messages/managed", "messages/inbox"]) {
    assert(inputs.includes(`src/main/${required}.ts`), `Missing Desktop module ${required}`);
  }
  assert(!inputs.some(path => /^src\/main\/(messages\/(process|vault|connection|tor)|idleEngine|daemon|index|secureStorage)\.ts$/.test(path)));
  assert(smoke || model, "No idleEngine import in Messages. Use --smoke only on the pre-integration checkout.");

  await build({ ...options, entryPoints: ["src/preload/messages.ts"], external: ["electron"],
    platform: "node", format: "cjs", outfile: join(dir, "preload/messages.cjs") });
  await build({ ...options, entryPoints: ["src/renderer/src/messages/index.ts"], platform: "browser",
    format: "esm", loader: { ".worklet.js": "file" }, define: { __MESSAGES_TEST_COPY__: "true" },
    outfile: join(dir, "renderer/assets/messages.js") });
  const html = await readFile(join(root, "src/renderer/messages.html"), "utf8");
  assert(html.includes('src="./src/messages/index.ts"'));
  await writeFile(join(dir, "renderer/messages.html"), html
    .replace("</head>", '<link rel="stylesheet" href="./assets/messages.css"></head>')
    .replace('src="./src/messages/index.ts"', 'src="./assets/messages.js"'));
}
