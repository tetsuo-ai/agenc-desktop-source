import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { buildNoWindowArchive } from "./build-no-window-archive.mjs";
import { checkGrokFile, checkHeadlessInputs, excludeHeadlessMessages, excludeWebMessages } from "./exclude-headless-messages.mjs";

test("Bot and web checks recognize private entry points and compiled IPC without rejecting agent chat", () => {
  checkHeadlessInputs({ "src/main/headless/bot/main.ts": {} });
  excludeHeadlessMessages("agenc-market.mjs", "const messages = []");
  excludeHeadlessMessages("runtime.js", "build({model,messages:request.messages});count({messages:requestMessages})");
  for (const name of ["src/main/messages/process.ts", "src\\preload\\messages.ts", "src/renderer/src/messages/index.ts",
    "src/shared/messages.ts", "out/main/messages-assets/arc", "assets/messages-test.js", "messages.html"]) {
    assert.throws(() => checkHeadlessInputs({ [name]: {} }), /headless/);
  }
  for (const text of ["agenc:messagesOpen", "AGENC-CHAT-CONNECT/1", 'invoke("messages:request",e)', "send(`messages:update`)", "__ARC_PINS__"]) {
    assert.throws(() => excludeHeadlessMessages("setup.mjs", Buffer.from(text)), /headless/);
    assert.throws(() => excludeWebMessages.generateBundle({}, {
      chunk: { type: "chunk", fileName: "index.js", code: text, modules: {} },
    }), /headless/);
  }
});

test("no-window refuses stale helper, relay, notices and renamed IPC before archiving", t => {
  const root = mkdtempSync(join(process.cwd(), ".messages-headless-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [coreDirectory, webDirectory, legalDirectory] = ["core", "web", "legal"].map(name => {
    const dir = join(root, name);
    mkdirSync(dir);
    writeFileSync(join(dir, "ordinary.js"), "const messages = []");
    return dir;
  });
  for (const [dir, name, text] of [[coreDirectory, "arc", "fixture"], [webDirectory, "relay.txt", "fixture"],
    [legalDirectory, "ARC-LICENSES.txt", "fixture"], [webDirectory, "stale.mjs", "agenc:messagesCount"]]) {
    const file = join(dir, name);
    writeFileSync(file, text);
    assert.throws(() => buildNoWindowArchive({ version: "1.0.0", outputDirectory: root,
      coreDirectory, webDirectory, legalDirectory }), /headless/);
    rmSync(file);
  }
});

test("Grok, web and no-window reject the Tor folder, pins and notices even with chat enabled for Grok", () => {
  for (const file of ["agenc-tor/tor", "resources/agenc-tor/LICENSES.txt", "packaging/tor.json", "tor"]) {
    assert.throws(() => checkHeadlessInputs({ [file]: {} }), /headless/);
    assert.throws(() => checkGrokFile(file, Buffer.from("data"), {}), /headless/);
  }
  for (const text of ["agenc-tor", "Tor Expert Bundle 16.0.4", "tor-expert-bundle-linux-x86_64-16.0.4.tar.gz"]) {
    assert.throws(() => excludeHeadlessMessages("legal/THIRD-PARTY-LICENSES.txt", text), /headless/);
    assert.throws(() => checkGrokFile("service.mjs", Buffer.from(text), null), /headless/);
  }
});

for (const field of ["onion-endpoint=", "onion-tls-spki-sha256="]) {
  test("Grok, web and windowless reject a loose " + field + " field in an ordinary file", () => {
    const data = Buffer.from(field + "fixture");
    assert.throws(() => excludeHeadlessMessages("host.mjs", data), /headless/);
    assert.throws(() => excludeWebMessages.generateBundle({}, {
      item: { type: "asset", fileName: "index.html", source: data },
    }), /headless/);
    for (const pins of [undefined, {}]) assert.throws(() => checkGrokFile("service.mjs", data, pins), /headless/);
  });
}
