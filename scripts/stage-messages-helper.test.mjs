import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { loadConfigFromFile } from "electron-vite";
import { buildNoWindowArchive } from "./build-no-window-archive.mjs";
import { checkHeadlessInputs, excludeWebMessages } from "./exclude-headless-messages.mjs";
import { stageTor } from "./stage-tor.mjs";
import { torFixture, change, withOnion } from "./tor.fixture.mjs";
import { elf } from "./messages-elf.fixture.mjs";
import { messagesRelease, messagesTarget, stageMessagesHelper, stagePackagedMessages, verifyMessagesHelper } from "./stage-messages-helper.mjs";

const require = createRequire(import.meta.url);
const sha = value => createHash("sha256").update(value).digest("hex");
const key = n => Buffer.alloc(n, 5).toString("base64url");
const descriptor = ["AGENC-CHAT-CONNECT/1", "network-id=" + key(32), "server-name=relay.example",
  "dns-endpoint=relay.example:443", "dns-tls-spki-sha256=" + key(32), "account-service-public-key=" + key(1216), ""].join("\n");

function mac() {
  const b = Buffer.alloc(64);
  for (const [at, n] of [[0, 0xfeedfacf], [4, 0x0100000c], [12, 2], [16, 1], [20, 32]]) b.writeUInt32LE(n, at);
  return b;
}

function fixture(t, target = "linux-x64", arc = elf()) {
  const root = mkdtempSync(join(tmpdir(), "messages-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const resources = join(root, "resources"), input = join(root, "vendor/messages", target);
  const notices = "Example notices for " + target;
  for (const folder of [input, join(resources, "legal"), join(root, "packaging")]) mkdirSync(folder, { recursive: true });
  const relay = join(root, "packaging/messages-relay.txt");
  writeFileSync(join(root, "packaging/tor.json"), JSON.stringify({ ship: false }));
  writeFileSync(join(input, "arc"), arc);
  writeFileSync(join(input, "ARC-LICENSES.txt"), notices);
  const pin = JSON.parse(readFileSync("packaging/messages-helper.json"));
  pin.unsigned[target] = { buildSha256: sha(arc), noticesSha256: sha(notices), descriptorSha256: sha(descriptor) };
  function ship(value) {
    pin.ship = value;
    writeFileSync(join(root, "packaging/messages-helper.json"), JSON.stringify(pin));
  }
  function setRelay(text) {
    writeFileSync(relay, text);
    pin.unsigned[target].descriptorSha256 = sha(text);
    ship(true);
  }
  setRelay(descriptor);
  async function pack(pins, extra = {}) {
    const tree = join(root, "tree");
    const files = pins ? { "main/index.js": JSON.stringify(pins) + "agenc-messages", "preload/index.cjs": "agenc:messagesOpen",
      "preload/messages.cjs": "messages:request", "renderer/messages.html": '<script src="./assets/messages-123.js"></script>',
      "renderer/assets/messages-123.js": "page", ...extra } : { "main/index.js": "ordinary", ...extra };
    for (const [name, text] of Object.entries(files)) {
      const file = join(tree, "out", name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    await require("@electron/asar").createPackageWithOptions(tree, join(resources, "app.asar"), {});
  }
  const options = { projectRoot: root, target, resourcesDirectory: resources };
  return { root, resources, input, relay, setRelay, ship, pack, options, dest: join(resources, "agenc-messages") };
}

for (const [target, bytes] of [["linux-x64", elf()], ["darwin-arm64", mac()]]) {
  test(target + " stages only verified bytes and checks the finished app again", async t => {
    const { pack, options, dest, resources, setRelay } = fixture(t, target, bytes);
    setRelay(withOnion(descriptor));
    const pins = { arc: sha(bytes), descriptor: sha(withOnion(descriptor).trim()) };
    const tor = torFixture(options.projectRoot, target);
    Object.assign(options, tor.options);
    await pack({ ...pins, tor: tor.main.toString() });
    assert.deepEqual(await stagePackagedMessages(options), pins);
    assert.deepEqual(readdirSync(dest).sort(), ["arc", "relay.txt"]);
    assert.ok(!existsSync(join(resources, "app.asar.unpacked")));
    assert.throws(() => stageMessagesHelper(options), /already exists/);
    verifyMessagesHelper(options);
    for (const [file, mode] of [["agenc-messages/arc", 0o755], ["agenc-messages/relay.txt", 0o644], ["legal/ARC-LICENSES.txt", 0o644]]) {
      const path = join(resources, file), original = readFileSync(path);
      chmodSync(path, 0o600);
      assert.throws(() => verifyMessagesHelper(options), /mode/);
      chmodSync(path, mode);
      writeFileSync(path, "changed");
      assert.throws(() => verifyMessagesHelper(options), /SHA-256/);
      writeFileSync(path, original);
    }
  });
}

test("missing, changed or linked inputs cannot leave a partial stage", t => {
  const { options, dest, input, relay } = fixture(t);
  for (const path of [relay, join(input, "arc"), join(input, "ARC-LICENSES.txt")]) {
    const original = readFileSync(path);
    for (const value of ["changed", ""]) {
      writeFileSync(path, value);
      assert.throws(() => stageMessagesHelper(options), /SHA-256|size/);
    }
    rmSync(path);
    assert.throws(() => stageMessagesHelper(options), /missing/);
    writeFileSync(path + ".other", original);
    symlinkSync(path + ".other", path);
    assert.throws(() => stageMessagesHelper(options), /unsafe/);
    rmSync(path);
    writeFileSync(path, original);
    assert.ok(!existsSync(dest));
  }
});

test("even pinned inputs must fit the target, signing method and Linux floor", t => {
  for (const [bytes, reason] of [[mac(), /native/], [elf("2.39"), /glibc/], [elf("2.38.1"), /glibc/],
    [elf("2.36", "libssl.so.3"), /library/], [elf().subarray(0, 96), /ELF/]]) {
    const { options, dest } = fixture(t, "linux-x64", bytes);
    assert.throws(() => stageMessagesHelper(options), reason);
    assert.ok(!existsSync(dest));
  }
  const { options } = fixture(t, "darwin-arm64", mac());
  assert.throws(() => stageMessagesHelper({ ...options, identity: "Developer ID" }), /Developer ID.*change/);
});

test("off, unsupported and public builds leave resources alone and reject leftovers", async t => {
  const { root, resources, ship, pack, options, input, dest } = fixture(t);
  for (const target of ["darwin-x64", "win32-x64", "snap"]) assert.equal(stageMessagesHelper({ ...options, target }), null);
  assert.equal(messagesTarget({ electronPlatformName: "linux", arch: 1, outDir: "dist/snap", targets: [{name:"dir"}] }), "snap");
  ship(false);
  assert.equal(stageMessagesHelper(options), null);
  assert.deepEqual(readdirSync(resources), ["legal"]);
  await pack();
  verifyMessagesHelper(options);
  for (const path of [dest, join(resources, "legal/ARC-LICENSES.txt"), join(resources, "app.asar.unpacked/out/main/messages-assets")]) {
    mkdirSync(path, { recursive: true });
    assert.throws(() => verifyMessagesHelper(options), /Unexpected/);
    rmSync(path, { recursive: true });
  }
  await pack({ arc: "x", descriptor: "y" });
  assert.throws(() => verifyMessagesHelper(options), /switch/);
  ship(true);
  rmSync(input, { recursive: true });
  assert.throws(() => stageMessagesHelper(options), /Provide/);
  writeFileSync(join(root, ".public-source"), "");
  const lines = [];
  assert.equal(messagesRelease(root, options.target, line => lines.push(line)), null);
  assert.equal(lines.length, 1);
  assert.equal(stageMessagesHelper(options), null);
});

test("the release Vite defines preserve the installed launch policy and the builder keeps the right entries", {
  skip: !["linux-x64", "darwin-arm64"].includes(process.platform + "-" + process.arch),
}, async t => {
  const { root, ship, setRelay, options } = fixture(t, process.platform + "-" + process.arch, process.platform === "linux" ? elf() : mac());
  for (const name of ["scripts", "node_modules", "packaging/job-room"]) symlinkSync(resolve(name), join(root, name), "dir");
  for (const name of ["electron.vite.config.ts", "electron-builder.yml"]) copyFileSync(name, join(root, name));
  const tor = torFixture(root, options.target);
  const { pin } = tor;
  setRelay(withOnion(descriptor));
  const results = [];
  for (const on of [false, true]) {
    ship(on);
    const { config } = await loadConfigFromFile({ command: "build", mode: "production" }, join(root, "electron.vite.config.ts"));
    if (on) {
      // Feed the main process define to the actual launcher. The archive
      // metadata is for the packager only and must not enter this receipt.
      await stageTor(tor.options);
      const { outputFiles } = await build({ stdin: { resolveDir: process.cwd(), contents:
        'import { torCommand } from "./src/main/messages/tor.ts"; export const command = (dir, data) => torCommand(dir, data, data + "/s", __TOR_PIN__);' },
        define: config.main.define, bundle: true, platform: "node", format: "esm", write: false });
      const { command } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
      const dir = realpathSync(tor.dest);
      const launch = () => command(dir, join(realpathSync(root), "private"));
      await launch();
      for (const name of ["tor", "manifest.json"]) {
        const path = join(dir, name), original = readFileSync(path);
        writeFileSync(path, change(original));
        await assert.rejects(launch());
        writeFileSync(path, original);
      }
      renameSync(join(dir, "tor"), join(dir, "other"));
      await assert.rejects(launch());
      renameSync(join(dir, "other"), join(dir, "tor"));
      await launch();
    }
    assert.deepEqual(JSON.parse(config.main.define.__TOR_PIN__), on ? { version: pin.version, files: pin.files } : null);
    assert.equal(config.preload.define.__TOR_PIN__, undefined);
    assert.equal(config.renderer.define.__TOR_PIN__, undefined);
    assert.equal(config.preload.define.__MESSAGES_PILOT__, String(on));
    assert.equal(!!config.renderer.build.rollupOptions.input.messages, on);
    const { outputFiles } = await build({ entryPoints: ["src/main/launchSnapshot.ts"], define: config.main.define,
      platform: "node", format: "esm", write: false });
    const { refusedSwitch } = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
    results.push(["no-sandbox", "disable-web-security", "remote-debugging-pipe", "load-extension"].map(
      name => refusedSwitch(true, ["--" + name], key => key === name)));
    const builder = await require("app-builder-lib/out/util/config/config.js").getConfig(root, "electron-builder.yml");
    assert.ok(builder.mac.signIgnore.includes("/Contents/Resources/agenc-tor/"));
    await builder.afterExtract?.({ packager: { config: builder, projectDir: root }, electronPlatformName: process.platform, arch: process.arch });
    const { FileMatcher } = require("app-builder-lib/out/fileMatcher.js");
    const filter = new FileMatcher(root, root, s => s, builder.files[0].filter).createFilter();
    for (const name of ["preload/messages.cjs", "renderer/messages.html", "renderer/assets/messages-123.js", "main/messages-assets/arc"])
      assert.equal(filter(join(root, "out", name), { isDirectory: () => false }), on && !name.startsWith("main/"), name);
  }
  assert.deepEqual(results[0], [null, null, "remote-debugging-pipe", "load-extension"]);
  assert.deepEqual(results[1], results[0]);
});

test("Grok Bot, web and no-window guards still reject shipping inputs", t => {
  const { root, options, resources } = fixture(t);
  stageMessagesHelper(options);
  assert.throws(() => checkHeadlessInputs({ "src/main/messages/window.ts": {} }), /headless/);
  assert.throws(() => excludeWebMessages.generateBundle({}, {
    asset: { type: "asset", fileName: "renamed", source: descriptor },
  }), /headless/);
  const standard = join(root, "ordinary");
  mkdirSync(standard);
  writeFileSync(join(standard, "index.js"), "ordinary");
  assert.throws(() => buildNoWindowArchive({ outputDirectory: root, coreDirectory: standard,
    webDirectory: standard, legalDirectory: join(resources, "legal") }), /headless/);
});

test("the finished Messages check requires Tor, its compiled pins and the correct legal list", async t => {
  const { root, options, pack, setRelay } = fixture(t);
  setRelay(withOnion(descriptor));
  const tor = torFixture(root);
  const pins = stageMessagesHelper(options);
  await pack(pins);
  assert.throws(() => verifyMessagesHelper(options), /Tor/);
  const { stageTor } = await import("./stage-tor.mjs");
  await stageTor(tor.options);
  assert.throws(() => verifyMessagesHelper(options), /compiled/);
  await pack({ ...pins, tor: tor.main.toString() });
  verifyMessagesHelper(options);
  for (const name of readdirSync(tor.dest)) {
    const file = join(tor.dest, name), data = readFileSync(file);
    writeFileSync(file, change(data));
    assert.throws(() => verifyMessagesHelper(options), /Tor/);
    rmSync(file);
    assert.throws(() => verifyMessagesHelper(options), /Tor/);
    writeFileSync(file, data, { mode: name === "tor" ? 0o755 : 0o644 });
  }
  writeFileSync(join(tor.dest, "geoip"), "unexpected");
  assert.throws(() => verifyMessagesHelper(options), /Tor/);
});

test("a build without Messages rejects Tor on disk, in ASAR, unpacked or in the notices", async t => {
  for (const target of ["snap", "darwin-x64", "win32-x64", "linux-x64", "darwin-arm64"]) {
    const { resources, options, pack, ship } = fixture(t, target);
    if (["linux-x64", "darwin-arm64"].includes(target)) ship(false);
    await pack();
    assert.equal(await stagePackagedMessages(options), null);
    for (const entry of ["agenc-tor", "app.asar.unpacked/out/main/agenc-tor", "legal/THIRD-PARTY-LICENSES.txt"]) {
      const file = join(resources, entry);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "Tor Expert Bundle 16.0.4");
      assert.throws(() => verifyMessagesHelper(options), /Tor|Unexpected/);
      rmSync(file);
    }
    await pack(null, { "main/agenc-tor/tor": "stale" });
    assert.throws(() => verifyMessagesHelper(options), /switch|Tor/);
  }
});

test("a release pairs the Tor switch with exactly two ordered and pinned onion fields", async t => {
  const { root, options, dest, setRelay, pack } = fixture(t);
  const { save, pin } = torFixture(root);
  const release = () => messagesRelease(root, options.target);
  assert.throws(release, /onion/);
  assert.throws(() => stageMessagesHelper(options), /onion/);
  assert.equal(existsSync(dest), false);
  const valid = withOnion(descriptor);
  for (const bad of [valid.replace(/^onion-tls-.*\n/m, ""), valid.replace(/^onion-endpoint=.*\n/m, ""),
    valid.replace(/(dns-tls-.*\n)(onion-.*\nonion-.*\n)/, "$2$1"), withOnion(descriptor).replace(/(onion-.*\n)/, "$1$1")]) {
    setRelay(bad);
    assert.throws(release, /descriptor/);
  }
  setRelay(valid);
  assert.deepEqual(release().tor, { version: pin.version, files: pin.files });
  assert.equal(release().relay.toString(), valid.trim());
  save(false);
  assert.throws(release, /onion/);
  setRelay(descriptor);
  assert.equal(release().tor, null);
  await pack(release().pins);
  assert.deepEqual(await stagePackagedMessages(options), release().pins);
  assert.equal(existsSync(join(options.resourcesDirectory, "agenc-tor")), false);
});

for (const [target, bytes] of [["linux-x64", elf()], ["darwin-arm64", mac()]]) {
  test("the builder checks again after signing and rejects a damaged final artifact on " + target, async t => {
    const {root, pack, options, setRelay} = fixture(t,target,bytes);
    setRelay(withOnion(descriptor));
    const tor = torFixture(root,target);
    Object.assign(options,tor.options);
    const pins = stageMessagesHelper(options);
    await stageTor(tor.options);
    await pack({...pins,tor:tor.main.toString()});
    const stage = require.resolve("./electron-builder-after-pack.cjs");
    const hooks = require.resolve("./electron-builder-artifact-hooks.cjs");
    const original = require(stage);
    t.after(()=>{require.cache[stage].exports = original; delete require.cache[hooks];});
    // Skip Core staging and the Electron executable. Run the actual installer hooks.
    require.cache[stage].exports = async()=>({messages:options});
    delete require.cache[hooks];
    const config = require(hooks)({projectDir:root});
    const [nodeName,arch] = target.split("-");
    const packager = {info:{disposeOnBuildFinish(){}},platform:{nodeName}};
    await config.afterPack({packager});
    await config.artifactBuildStarted();
    const file = join(tor.dest,"tor");
    const installed = readFileSync(file);
    writeFileSync(file,change(installed));
    await assert.rejects(config.artifactBuildStarted(), /Tor/);
    writeFileSync(file,installed);
    for (const ext of (nodeName === "linux" ? ["deb","AppImage"] : ["zip"])) {
      const file = join(root,"AgenC-arm64."+ext);
      writeFileSync(file,"incomplete");
      await assert.rejects(config.artifactBuildCompleted({packager,file,arch}));
    }
  });
}

test("rejects a linked installed relay even when its bytes and permissions match", async t=>{
  const {root,pack,options,dest} = fixture(t);
  const pins = stageMessagesHelper(options);
  await pack(pins);
  verifyMessagesHelper(options);
  const {linkSync} = await import("node:fs");
  linkSync(join(dest,"relay.txt"),join(root,"other"));
  assert.throws(()=>verifyMessagesHelper(options),/Messages/);
});
