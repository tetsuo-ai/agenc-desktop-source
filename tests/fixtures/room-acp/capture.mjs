import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

export function checkCapture(compressed, dir, agent, secret, answer) {
  const snap = JSON.parse(inflateSync(compressed));
  const disk = inflateSync(Buffer.from(snap.disk, "base64")),
    packets = Buffer.from(snap.capture, "base64");
  assert.equal(disk.length, 2 * (4096 + 1024 * 1024));
  assert.deepEqual(snap.interfaces, ["lo"]);
  assert.equal(snap.deviceMode, 0o600);
  assert.equal(snap.deviceUid, 1001);
  const values = Object.entries(snap.files).map(([path, s]) => [path, Buffer.from(s, "base64")]);
  const marker = agent.startsWith("antigravity") ? "room-placeholder" : "Bearer room-placeholder";
  // The gateway writes the request, with its placeholder authorization, to the model disk's request slot, and the
  // observer reads the disk O_DIRECT (observe.py), so both the disk and the loopback packets carry the placeholder.
  for (const data of [disk, packets]) assert.ok(data.includes(Buffer.from(marker)), "Missing placeholder");
  for (const data of [disk, packets]) assert.ok(data.includes(Buffer.from(answer)), "Missing provider reply");
  for (const data of [disk, packets, ...values.map(([, v]) => v)])
    assert.ok(!data.includes(Buffer.from(secret)), "Credential reached the room");
  const binary = agent.startsWith("pi-") ? "/agent/pi" : {
    grok: "/agent/grok",
    opencode: "/agent/opencode",
    "opencode-go": "/agent/opencode",
    hermes: "/agent/hermes/runtime/bin/python3.14",
    antigravity: "/agent/agy",
    "antigravity-business": "/agent/agy",
  }[agent];
  const arg = values.filter(([p]) => p.endsWith("/cmdline"));
  const envs = values.filter(([p]) => p.endsWith("/environ"));
  assert.ok(
    arg.some(([p, v]) => snap.uids[p.slice(0, -8)] === 1000 && v.includes(Buffer.from(binary))),
    "Missing job process",
  );
  assert.ok(
    arg.some(([p, v]) => snap.uids[p.slice(0, -8)] === 1001 && v.includes(Buffer.from("/agent/run.py"))),
    "Missing relay",
  );
  assert.ok(envs.some(([, v]) => v.includes(Buffer.from("room-placeholder"))));
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  writeFileSync(join(dir, "loopback.pcap"), packets);
  writeFileSync(join(dir, "model.raw"), disk);
  writeFileSync(join(dir, "guest.json.z"), compressed);
  writeFileSync(
    join(dir, "capture.json"),
    JSON.stringify(
      {
        agent,
        binary,
        interfaces: snap.interfaces,
        deviceUid: snap.deviceUid,
        jobUid: 1000,
        relayUid: 1001,
        environments: envs.length,
        argumentLists: arg.length,
        paths: values.length,
        packetBytes: packets.length,
        packetSha256: hash(packets),
        modelSha256: hash(disk),
        modelBytes: disk.length,
        guestSha256: hash(compressed),
        credentialPresent: false,
      },
      null,
      2,
    ) + "\n",
  );
}
export function extractCapture(room, dest) {
  const disk = join(room, "work.img");
  const get = (path) => execFileSync("debugfs", ["-R", "cat " + path, disk], {
    stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
  });
  const capture = get("/.acp-proof");
  if (!capture.length) throw new Error(get("/.acp-proof-error").toString() || "The observer produced no capture.");
  inflateSync(capture);
  writeFileSync(dest, capture);
  return capture;
}
