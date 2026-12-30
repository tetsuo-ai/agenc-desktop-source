import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSync } from "tar";

export function change(bytes) {
  const other = Buffer.from(bytes);
  other[other.length >> 1] ^= 1;
  return other;
}

export const digest = data => ({ sha256: createHash("sha256").update(data).digest("hex"), bytes: data.length });

export function torFixture(root, target = "linux-x64") {
  const mac = target === "darwin-arm64";
  const names = mac ? ["tor", "libevent-2.1.7.dylib"] : ["tor", "libevent-2.1.so.7", "libcrypto.so.3", "libssl.so.3"];
  const archivePath = join(root, "tor.tar.gz");
  const licenses = join(root, "packaging/tor/LICENSES.txt");
  const list = join(root, "resources/legal/THIRD-PARTY-LICENSES.txt");
  const pinFile = join(root, "packaging/tor.json");
  const dest = join(root, "resources/agenc-tor");
  for (const dir of ["packaging/tor", "resources/legal", "tor/pluggable_transports", "debug", "data"])
    mkdirSync(join(root, dir), { recursive: true });
  const doc = Buffer.from("Tor Expert Bundle 16.0.4\nExample notices.\n");
  writeFileSync(licenses, doc);
  writeFileSync(list, "Other packages\n");
  const source = {}, files = {};
  for (const name of names) {
    const data = Buffer.from("native ".repeat(2000) + name);
    writeFileSync(join(root, "tor", name), data);
    source[name] = digest(data);
    files[name] = mac ? digest(Buffer.concat([data, Buffer.from(" signed")])) : source[name];
  }
  files["LICENSES.txt"] = digest(doc);
  for (const extra of ["tor/pluggable_transports/lyrebird", "debug/tor", "data/geoip"]) writeFileSync(join(root, extra), "omit");
  const slug = mac ? "macos-aarch64" : "linux-x86_64";
  const pin = { version: "0.4.9.18", archive: {
    url: "https://dist.torproject.org/torbrowser/16.0.4/tor-expert-bundle-" + slug + "-16.0.4.tar.gz",
    ...(mac && { files: source }),
  }, files };
  function save(ship = true) { writeFileSync(pinFile, JSON.stringify({ ship, [target]: pin })); }
  function repack(entries = ["tor", "debug", "data"]) {
    createSync({ cwd: root, gzip: true, file: archivePath, portable: true }, entries);
    Object.assign(pin.archive, digest(readFileSync(archivePath)));
    save();
  }
  repack();
  const calls = [];
  function codesign(command, args) {
    calls.push([command, args]);
    const file = args.at(-1);
    if (args.includes("--sign")) writeFileSync(file, " signed", { flag: "a" });
    return { status: 0, stdout: "", stderr: "CodeDirectory v=20500 flags=0x2(adhoc) hashes=123\nSignature=adhoc\n" };
  }
  const main = Buffer.from("agenc-tor " + JSON.stringify({ version: pin.version, files }));
  const options = { projectRoot: root, target, resourcesDirectory: join(root, "resources"), archivePath, codesign };
  return { options, dest, list, licenses, names, pinFile, pin, save, repack, calls, main };
}

// Keep these fixtures independent of when the public service adds its address.
export function withOnion(text) {
  const pair = "onion-endpoint=aaaqeayeaudaocajbifqydiob4ibceqtcqkrmfyydenbwha5dyp3kead.onion:443\n" +
    "onion-tls-spki-sha256=" + "A".repeat(43) + "\n";
  return text.replace(/^onion-.*\n/gm, "").replace(/^account-service-public-key=/m, pair + "account-service-public-key=");
}
