import { execFileSync } from "node:child_process";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import assert from "node:assert/strict";

export async function checkCapture(
  files: { name: string; sha256: string }[],
  out: string,
  token: string,
  evidence?: string,
) {
  const captures = files.filter((file) => /^room-proof(?:-[1-6])?\.txt$/.test(file.name));
  assert(captures.length > 0);
  const parts: Buffer[] = [];
  for (let i = 0; i < captures.length; i++) {
    const name = i === 0 ? "room-proof.txt" : "room-proof-" + i + ".txt";
    const file = captures.find((f) => f.name === name)!;
    parts.push(await readFile(join(out, file.sha256)));
  }
  const bytes = execFileSync("xz", ["-dc"], {
    input: Buffer.from(Buffer.concat(parts).toString(), "base64"),
    maxBuffer: 64 * 1024 * 1024,
  });
  const snapshot = JSON.parse(bytes.toString());
  const packets = Buffer.from(snapshot.capture, "base64"),
    disk = inflateSync(Buffer.from(snapshot.disk, "base64"));
  assert.deepEqual(snapshot.interfaces, ["lo"]);
  assert.deepEqual(snapshot.boundary, { jobUid: 1000, relayUid: 1001, deviceUid: 1001, deviceMode: 0o600 });
  assert.equal(disk.length, 2 * (4096 + 1024 * 1024));
  for (const b of [disk, packets]) {
    assert(b.includes(Buffer.from("Bearer room-placeholder")));
    assert(b.includes(Buffer.from("The file is ready.")));
    assert(!b.includes(Buffer.from(token)));
  }
  const paths = Object.entries(snapshot.files as Record<string, string>).map(
    ([path, data]) => [path, Buffer.from(data, "base64")] as const,
  );
  for (const [path, data] of paths) assert(!data.includes(Buffer.from(token)), path);
  const envs = paths.filter(([p]) => p.endsWith("/environ"));
  assert(envs.some(([, v]) => v.includes(Buffer.from("ROOM_MODEL_KEY=room-placeholder"))));
  const argv = paths.filter(([p]) => p.endsWith("/cmdline"));
  assert(argv.some(([, v]) => v.includes(Buffer.from("/agent/codex"))));
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await writeFile(join(evidence, "loopback.pcap"), packets);
    await writeFile(join(evidence, "model.raw"), disk);
    await writeFile(join(evidence, "snapshot.json"), bytes);
    await writeFile(
      join(evidence, "checks.json"),
      JSON.stringify(
        {
          files: paths.length,
          arguments: argv.length,
          environments: envs.length,
          packetBytes: packets.length,
          modelBytes: disk.length,
          hostCredentialSeen: false,
          placeholderSeen: true,
          answerSeen: true,
          boundary: snapshot.boundary,
        },
        null,
        2,
      ),
    );
  }
}
