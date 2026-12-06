import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function serveImages(base, release) {
  const delta = "job-room-codex-x86_64.delta";
  const paths = new Map([
    [delta, join(release, delta)],
    ...["vmlinuz", "rootfs.squashfs"].map((name) => ["job-room-x86_64-" + name, join(base, name)]),
  ]);
  const requests = [];
  let cut = true;
  const server = createServer(async (req, res) => {
    const name = req.url.slice(1);
    const path = paths.get(name);
    if (!path || req.method !== "GET") return res.writeHead(404).end();
    const { size } = await stat(path);
    const offset = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    requests.push({ name, offset, size });
    res.writeHead(offset ? 206 : 200, {
      "content-length": size - offset,
      "accept-ranges": "bytes",
      ...(offset && { "content-range": `bytes ${offset}-${size - 1}/${size}` }),
    });
    if (cut && name === delta) {
      cut = false;
      const stream = createReadStream(path, { end: 4 * 1024 * 1024 - 1 });
      stream.pipe(res, { end: false });
      stream.on("end", () => setTimeout(() => res.destroy(), 150));
    } else {
      const stream = createReadStream(path, { start: offset });
      res.on("close", () => stream.destroy());
      stream.pipe(res);
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: "http://127.0.0.1:" + server.address().port,
    requests,
    close: () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

export async function proveDownload({ cdp, shot, shots, app, ud, server }) {
  const selector = '.market-agent-image[data-image="codex"]';
  async function button(word) {
    const expression = `const row=document.querySelector('${selector}');
      const b=[...(row?.querySelectorAll("button")??[])].find(b=>b.textContent.startsWith("${word}"));
      if(!b || b.disabled)return false;
      b.scrollIntoView({block:"nearest"});
      const r=b.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2;
      return b.contains(document.elementFromPoint(x,y)) ? {x,y} : false;`;
    return cdp.waitFor(expression, word + " in Settings", 150000);
  }
  async function click(point) {
    for (const type of ["mousePressed", "mouseReleased"])
      await cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  }
  const start = await button("Download");
  await cdp.evaluate("await new Promise(resolve => setTimeout(resolve, 550));");
  await shot("00-codex-download.png");
  await click(start);
  const resume = await button("Resume");
  const installed = join(ud, "market-job-room", "codex");
  assert.equal(existsSync(join(installed, "manifest.json")), false);
  await shot("01-codex-resume.png");
  await click(resume);
  await cdp.waitFor(
    'return !!document.querySelector(".market-paid-agent input")',
    "verified image and login",
    120000,
  );
  const current = await cdp.evaluate("return await window.agenc.marketEarning();");
  assert.equal(current.takeJobs, false);
  assert.equal(current.paidAgent.choice, "core");
  assert.equal(current.paidAgent.codexAvailable, true);
  const pin = JSON.parse(await readFile(join(app, "packaging/job-room-codex/x86_64.json")));
  assert.deepEqual(JSON.parse(await readFile(join(installed, "manifest.json"))), pin);
  const checked = [];
  for (const entry of [pin.kernel, pin.rootfs]) {
    const path = join(installed, entry.file);
    assert.equal((await stat(path)).size, entry.bytes);
    const hash = createHash("sha256");
    for await (const bytes of createReadStream(path)) hash.update(bytes);
    const sha256 = hash.digest("hex");
    assert.equal(sha256, entry.sha256);
    checked.push({ file: entry.file, bytes: entry.bytes, sha256 });
  }
  assert.ok(server.requests.some((r) => r.name.endsWith(".delta") && r.offset > 0));
  await writeFile(
    join(shots, "installed-image.json"),
    JSON.stringify(
      {
        server: server.url,
        requests: server.requests,
        checked,
        takeJobs: current.takeJobs,
        selected: current.paidAgent.choice,
      },
      null,
      2,
    ) + "\n",
  );
  await shot("02-codex-installed.png");
  console.log("Settings resumed the release download. Both installed files match the shipping pins.");
}

export async function checkPaidDownload(delivered, call, job, answer, calls, routes) {
  const file = delivered.files.find((f) => f.name === "answer.txt");
  assert.ok(file);
  const saved = await call("jobs.file", { jobId: job.id, sha256: file.sha256 });
  const bytes = Buffer.from(saved.file.base64, "base64");
  assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
  assert.equal(bytes.toString(), answer);
  assert.deepEqual(
    calls.map((c) => c.path),
    [...routes, ...routes],
  );
  assert.ok(calls.every((c) => c.authorized && c.hasJobText));
  return { image: "installed-image.json", guestFile: file.name, sha256: file.sha256 };
}

export async function proveRemoval({ cdp, shot, shots, ud }) {
  await cdp.evaluate('window.dispatchEvent(new Event("agenc:market-earning-settings"));return true;');
  const point = await cdp.waitFor(
    `const row=document.querySelector('.market-agent-image[data-image="codex"]');
    const b=[...(row?.querySelectorAll("button")??[])].find(b=>b.textContent.startsWith("Remove Codex"));
    if(!b)return false;b.scrollIntoView({block:"nearest"});
    const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
    return b.contains(document.elementFromPoint(x,y))?{x,y}:false;`,
    "remove the unused Codex room",
  );
  await shot("04-remove-codex.png");
  for (const type of ["mousePressed", "mouseReleased"])
    await cdp.send("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
  await cdp.waitFor(
    `const e=await window.agenc.marketEarning();
    const image=e.paidAgent.images.find(image=>image.id==="codex");
    return e.room.available && !e.paidAgent.codexAvailable && image && !image.progress && !image.hasFiles;`,
    "Codex removed",
  );
  const base = join(ud, "market-job-room");
  const manifest = JSON.parse(await readFile(join(base, "manifest.json")));
  for (const f of [manifest.kernel, manifest.rootfs])
    assert.equal((await stat(join(base, f.file))).size, f.bytes);
  assert.equal(existsSync(join(base, "codex", "rootfs.squashfs")), false);
  await writeFile(
    join(shots, "removal.json"),
    JSON.stringify({ agent: "Codex", removed: true, baseRoomPresent: true }) + "\n",
  );
}
