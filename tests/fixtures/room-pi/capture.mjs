import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { checkCapture } from "../room-acp/capture.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
function verify(compressed, marker, answer, expectedCalls, file) {
  assert.match(marker, /^(?:sk-ant-api03-)?fake-(?:local-)?[0-9a-f]{64}$/);
  const snap = JSON.parse(inflateSync(compressed));
  const files = Object.entries(snap.files).map(([p, v]) => [p, Buffer.from(v, "base64")]);
  const disk = (v) => inflateSync(Buffer.from(v, "base64"));
  const snapshots = Object.entries(snap.modelDisks).map(([seq, v]) => [seq, disk(v)]);
  assert.equal(snapshots.length, expectedCalls);
  const packets = Buffer.from(snap.capture, "base64");
  const bytes = Buffer.from(marker);
  const needles = [
    bytes,
    Buffer.from(marker, "utf16le"),
    ...["hex", "base64", "base64url"].map((e) => Buffer.from(bytes.toString(e))),
    Buffer.from(Array.from(bytes, (b) => "%" + b.toString(16)).join("")),
  ];
  for (const [, data] of [["packets", packets], ...snapshots, ...files])
    for (const needle of needles) assert.ok(!data.includes(needle), "Stand-in credential reached the guest");
  for (const [, raw] of snapshots) {
    assert.equal(raw.length, 2105344);
    assert.ok(raw.includes(Buffer.from("Bearer room-placeholder")));
  }
  assert.ok(snapshots.at(-1)[1].includes(Buffer.from(answer)));
  const pi = files.find(([p, v]) => p.endsWith("/cmdline") && v.toString().split("\0")[0] === "/agent/pi");
  assert.ok(pi);
  const proc = pi[0].slice(0, -8);
  assert.equal(snap.uids[proc], 1000);
  const args = pi[1].toString().split("\0");
  assert.equal(args[args.indexOf("--mode") + 1], "rpc");
  assert.equal(args[args.indexOf("--extension") + 1], "/agent/room-tool.mjs");
  assert.equal(args[args.indexOf("--tools") + 1], "room_bash");
  const env = files.find(([path]) => path === proc + "/environ");
  assert.ok(env[1].toString().split("\0").includes("PI_ROOM_KEY=room-placeholder"));
  assert.ok(files.some(([p]) => p.endsWith("/models.json")));
  const log = files.find(([p]) => p === "/tmp/pi-room.log");
  assert.ok(log, "Missing Pi diagnostics");
  if (file) assert.equal(files.find(([p]) => p === "/work/outbox/welcome.txt")?.[1].toString(), file);
  return {
    packetSha256: sha(packets),
    modelSha256: sha(disk(snap.disk)),
    guestSha256: sha(compressed),
    modelReplies: snapshots.map(([seq, b]) => ({ sequence: Number(seq), bytes: b.length, sha256: sha(b) })),
    piEnvironmentCaptured: true,
    piLogBytes: log[1].length,
    deliveryFileCaptured: !!file,
    credentialPresent: false,
  };
}

export function checkPiCapture(compressed, dir, id, marker, answer, calls, file) {
  const checked = verify(compressed, marker, answer, calls, file);
  checkCapture(compressed, dir, id, marker, answer);
  const path = join(dir, "capture.json");
  const report = JSON.parse(readFileSync(path));
  const fixture = { prefix: marker.slice(0, -64), nonce: marker.slice(-64), answer, calls, file };
  writeFileSync(path, JSON.stringify({ ...report, ...checked, standIn: fixture }, null, 2) + "\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const dir of process.argv.slice(2)) {
    const report = JSON.parse(readFileSync(join(dir, "capture.json")));
    const f = report.standIn;
    const checked = verify(
      readFileSync(join(dir, "guest.json.z")),
      f.prefix + f.nonce,
      f.answer,
      f.calls,
      f.file,
    );
    assert.equal(sha(readFileSync(join(dir, "loopback.pcap"))), checked.packetSha256);
    assert.equal(sha(readFileSync(join(dir, "model.raw"))), checked.modelSha256);
    for (const [k, v] of Object.entries(checked)) assert.deepEqual(report[k], v);
    console.log("Verified", dir);
  }
}
