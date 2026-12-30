import assert from "node:assert/strict";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { readTorPin, smokeTor, stageTor, verifyTor } from "./stage-tor.mjs";
import { change, digest, torFixture } from "./tor.fixture.mjs";

function fixture(t, target) {
  const root = mkdtempSync(join(tmpdir(), "tor-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return torFixture(root, target);
}

test("the two release pins name the approved archives, the runtime and the packaged notices", () => {
  const pins = JSON.parse(readFileSync("packaging/tor.json"));
  assert.deepEqual(Object.keys(pins).sort(), ["darwin-arm64", "linux-x64", "ship"]);
  assert.equal(pins.ship, /^onion-endpoint=/m.test(readFileSync("packaging/messages-relay.txt", "utf8")));
  assert.deepEqual(pins["darwin-arm64"].files.tor, { bytes: 8632848,
    sha256: "cb9e2d13313b24250726e80dcc2d9bc08b75337ce8b5559a972329810fc55395" });
  assert.deepEqual(pins["darwin-arm64"].files["libevent-2.1.7.dylib"], { bytes: 395664,
    sha256: "3ba0b91f525812ed58f80f7a10eb39acf795d8ad50092967b718a235fff0ba14" });
  for (const [target, bytes, sha] of [
    ["linux-x64", 33873831, "a5ac5838df392c793e98170ff86b4de01d85e9ac11a6471e5c8b6b60c83fc6c7"],
    ["darwin-arm64", 19130658, "cad68d130daeaa24a10a6dd3c42174f5c20cbc0a91e84a9e0a88422fafebf0c8"],
  ]) {
    const pin = readTorPin(process.cwd(), target);
    assert.equal(pin.version, "0.4.9.18");
    assert.equal(pin.archive.bytes, bytes);
    assert.equal(pin.archive.sha256, sha);
    const doc = readFileSync("packaging/tor/LICENSES.txt");
    assert.ok(doc.includes("agenc-tor-source-16.0.4.tar.xz"));
    assert.deepEqual(pin.files["LICENSES.txt"], digest(doc));
    for (const term of ["GNU GENERAL PUBLIC LICENSE", "Version 3, 29 June 2007", "Equi-X", "HashX", "OpenSSL",
      "Apache License", "Libevent", "zlib", "Corresponding Source", "The Tor Project"]) assert.ok(doc.includes(term), term);
  }
});

for (const target of ["linux-x64", "darwin-arm64"]) {
  test(target + " stages only the pins and rejects every missing, changed, linked or extra installed file", async t => {
    const { options, dest, list, licenses, pin, names, main } = fixture(t, target);
    await stageTor(options);
    const check = () => verifyTor(options, main);
    check();
    assert.deepEqual(readdirSync(dest).sort(), [...names, "LICENSES.txt", "manifest.json"].sort());
    assert.deepEqual(JSON.parse(readFileSync(join(dest, "manifest.json"))), { version: pin.version, files: pin.files });
    assert.ok(readFileSync(list).includes(readFileSync(licenses)));
    await assert.rejects(stageTor(options), /already exists/);
    for (const path of [...readdirSync(dest).map(file => join(dest, file)), list]) {
      const mode = basename(path) === "tor" ? 0o755 : 0o644;
      const bytes = readFileSync(path);
      writeFileSync(path, change(bytes));
      assert.throws(check, /Tor/, path);
      rmSync(path);
      assert.throws(check, /Tor/, path);
      const saved = join(options.projectRoot, "saved");
      writeFileSync(saved, bytes, { mode });
      symlinkSync(saved, path);
      assert.throws(check, /Tor/);
      rmSync(path);
      rmSync(saved);
      writeFileSync(path, bytes, { mode });
      check();
    }
    for (const name of [".other", "geoip", "debug", "pluggable_transports"]) {
      mkdirSync(join(dest, name));
      assert.throws(check, /Tor/);
      rmSync(join(dest, name), { recursive: true });
    }
    const executable = join(dest, "tor");
    chmodSync(executable, 0o644);
    assert.throws(check, /Tor/);
    chmodSync(executable, 0o755);
    linkSync(executable, join(options.projectRoot, "another"));
    assert.throws(check, /Tor/);
    rmSync(join(options.projectRoot, "another"));
    for (const { sha256 } of Object.values(pin.files)) {
      assert.throws(() => verifyTor(options, Buffer.from(main.toString().replace(sha256, "0".repeat(64)))), /compiled/);
    }
    for (const value of ["LICENSES.txt", String(pin.files.tor.bytes)])
      assert.throws(() => verifyTor(options, Buffer.from(main.toString().replaceAll(value, "wrong"))), /compiled/);
    check();
  });

  test(target + " refuses a changed byte and a missing input before copying any file", async t => {
    const { options, names, licenses, dest, repack, pinFile } = fixture(t, target);
    const { projectRoot: root, archivePath } = options;
    for (const file of [pinFile, archivePath, licenses, ...names.map(name => join(root, "tor", name))]) {
      const bytes = readFileSync(file);
      const member = names.includes(basename(file));
      for (const damaged of [true, false]) {
        if (damaged) writeFileSync(file, change(bytes));
        else rmSync(file);
        // Re-pin the archive alone to reach each member check.
        if (member) repack();
        await assert.rejects(stageTor(options), /Tor/, file);
        assert.equal(existsSync(dest), false);
      }
      writeFileSync(file, bytes);
      if (member) repack();
    }
    await stageTor(options);
  });
}

test("the download accepts only the pinned address, length and digest, with no redirects or fallback", async t => {
  const { options, pin, save, dest } = fixture(t);
  const bytes = readFileSync(options.archivePath);
  const url = pin.archive.url;
  const online = { ...options, archivePath: null };
  let reply;
  const fetch = t.mock.method(globalThis, "fetch", async (input, init) => {
    assert.equal(input, url);
    assert.equal(init.redirect, "error");
    return reply;
  });
  for (const address of ["http://example.org", url + "?x", url.replace("linux-x86_64", "macos-aarch64")]) {
    pin.archive.url = address;
    save();
    await assert.rejects(stageTor(online), /Tor/);
  }
  assert.equal(fetch.mock.callCount(), 0);
  pin.archive.url = url;
  save();
  for (reply of [new Response(null, { status: 404 }), new Response(null, { status: 302 }),
    new Response(change(bytes)), new Response(bytes.subarray(1)), new Response(Buffer.concat([bytes, Buffer.alloc(1)])),
    new Response(bytes, { headers: { "content-length": 2 } })]) {
    await assert.rejects(stageTor(online), /Tor/);
    assert.equal(existsSync(dest), false);
  }
  reply = new Response(bytes);
  await stageTor(online);
  assert.equal(fetch.mock.callCount(), 7);
});

test("no archive link, duplicate, wrong platform or unreviewed name becomes an installed file", async t => {
  const { options, pin, repack, dest, save } = fixture(t);
  for (const key of ["../out", "geoip", "tor.exe", "libevent-2.1.7.dylib"]) {
    pin.files[key] = pin.files.tor;
    save();
    await assert.rejects(stageTor(options), /Tor/);
    delete pin.files[key];
  }
  repack(["tor", "tor/tor"]);
  await assert.rejects(stageTor(options), /Tor/);
  const binary = join(options.projectRoot, "tor/tor");
  rmSync(binary);
  symlinkSync("libssl.so.3", binary);
  repack();
  await assert.rejects(stageTor(options), /Tor/);
  assert.equal(existsSync(dest), false);
});

test("the Mac signs both files before sealing, rejects hardened runtime and entitlements and refuses a different signing result", async t => {
  const { options, names, calls, main, pin, save, dest } = fixture(t, "darwin-arm64");
  const hash = pin.files.tor.sha256;
  pin.files.tor.sha256 = "1".repeat(64);
  save();
  await assert.rejects(stageTor(options), /Tor/);
  assert.equal(existsSync(dest), false);
  pin.files.tor.sha256 = hash;
  save();
  calls.length = 0;
  await stageTor(options);
  verifyTor(options, main);
  for (const name of names) {
    const args = calls.filter(([command, argv]) => command === "/usr/bin/codesign" && basename(argv.at(-1)) === name)
      .map(([, argv]) => argv.join(" "));
    const signing = calls.filter(([, argv]) => argv.includes("--sign") && basename(argv.at(-1)) === name);
    assert.deepEqual(signing.map(([, argv]) => argv.slice(0, -1)), [["--force", "--sign", "-", "--timestamp=none"]]);
    assert.ok(args.some(line => line.includes("--entitlements")));
    assert.ok(args.some(line => line.includes("--verify") && line.includes("--strict")));
  }
  for (const result of [{ status: 1 }, { status: 0, stderr: "Signature=adhoc" },
    { status: 0, stderr: "CodeDirectory v=20500 flags=0x10002(adhoc,runtime) hashes=123\nSignature=adhoc\n" },
    { status: 0, stderr: "CodeDirectory v=20500 flags=0x2(adhoc) hashes=123\nSignature=adhoc\n", stdout: "<plist><dict/></plist>" }])
    assert.throws(() => verifyTor({ ...options, codesign: () => result }, main), /Tor/);
});

test("the offline launch check uses only the packaged libraries and an isolated configuration", t => {
  for (const target of ["linux-x64", "darwin-arm64"]) {
    const { options, dest, pin } = fixture(t, target);
    let count = 0;
    smokeTor(options, (file, args, { env }) => {
      assert.equal(file, join(dest, "tor"));
      assert.equal(env.LD_LIBRARY_PATH, target === "linux-x64" ? "$ORIGIN" : undefined);
      assert.equal(env.DYLD_LIBRARY_PATH, undefined);
      assert.equal(env.LD_PRELOAD, undefined);
      assert.ok(env.HOME.startsWith(tmpdir()));
      if (!count++) {
        assert.deepEqual(args, ["--version"]);
        return { status: 0, stdout: "Tor version " + pin.version + " (git-5c3821948ec0b73c).\n" };
      }
      assert.equal(args[0], "--verify-config");
      const config = readFileSync(args[args.indexOf("-f") + 1], "utf8");
      assert.match(config, /^DisableNetwork 1$/m);
      assert.match(config, /^SocksPort 0$/m);
      return { status: 0, stdout: "Configuration was valid\n" };
    });
    assert.equal(count, 2);
    for (const status of [0, 1]) assert.throws(() => smokeTor(options, () => ({ status, stdout: "unexpected" })), /Tor/);
  }
});
