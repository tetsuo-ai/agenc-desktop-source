import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

/**
 * The drag-in image fetch on Electron's real network stack. Electron's net.fetch follows a redirect
 * to file:// and returns the local file's bytes; the app's fetch must never do that, while ordinary
 * web redirects keep working.
 */
it("keeps a dropped image URL on the web through real Electron redirects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-image-download-net-"));
  const modulePath = join(directory, "image-download.cjs");
  const mainPath = join(directory, "main.cjs");
  try {
    await build({ entryPoints: [join(repoRoot, "src/main/image-download.ts")], bundle: true,
      platform: "node", format: "cjs", external: ["electron"], outfile: modulePath, logLevel: "silent" });
    await writeFile(mainPath, String.raw`
      const { app, net } = require("electron");
      const fs = require("node:fs"); const http = require("node:http"); const path = require("node:path");
      const { downloadImageAttachment, manualRedirectFetch } = require(process.env.IMAGE_DOWNLOAD_MODULE);
      const root = process.env.IMAGE_DOWNLOAD_ROOT;
      app.setPath("userData", path.join(root, "profile"));
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
      const secret = path.join(root, "secret.png");
      fs.writeFileSync(secret, Buffer.concat([png, Buffer.from("SECRET")]));
      const requests = [];
      const server = http.createServer((request, response) => {
        requests.push(request.url);
        if (request.url === "/cat.png") { response.writeHead(200, { "content-type": "image/png" }); response.end(Buffer.concat([png, Buffer.from("CAT")])); return; }
        if (request.url === "/to-cat") { response.writeHead(302, { location: "/cat.png" }); response.end(); return; }
        if (request.url === "/to-file") { response.writeHead(302, { location: "file://" + secret }); response.end(); return; }
        if (request.url === "/loop") { response.writeHead(302, { location: "/loop" }); response.end(); return; }
        response.writeHead(200, { "content-type": "text/html" }); response.end("<p>not an image</p>");
      });
      app.whenReady().then(async () => {
        try {
          await new Promise(listening => server.listen(0, "127.0.0.1", listening));
          const base = "http://127.0.0.1:" + server.address().port;
          const attachments = path.join(root, "attachments");
          const fetchImpl = manualRedirectFetch(options => net.request(options));
          const drop = url => downloadImageAttachment(url, { dir: attachments, fetchImpl });
          const result = { direct: await drop(base + "/cat.png"), redirected: await drop(base + "/to-cat"),
            toFile: await drop(base + "/to-file"), loop: await drop(base + "/loop"), page: await drop(base + "/page"), requests };
          result.saved = fs.readdirSync(attachments).map(name => fs.readFileSync(path.join(attachments, name)).subarray(png.length).toString());
          server.close();
          process.stdout.write("RESULT:" + JSON.stringify(result) + "\n", () => app.quit());
        } catch (error) {
          process.stderr.write(String(error && error.stack || error));
          app.exit(1);
        }
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
        IMAGE_DOWNLOAD_MODULE: modulePath, IMAGE_DOWNLOAD_ROOT: directory }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Image download harness timed out\n${stderr}`)); }, 30_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Image download harness exited ${code}\n${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");
    if (marker < 0) throw new Error(`No image download result\n${output}`);
    const result = JSON.parse(output.slice(marker + 7).split("\n")[0]!);
    expect(result.direct).toMatch(/dropped-\d+\.png$/);
    expect(result.redirected).toMatch(/dropped-\d+(-1)?\.png$/);
    expect(result.toFile).toBeNull();
    expect(result.loop).toBeNull();
    expect(result.page).toBeNull();
    // Each redirect was requested by the app itself, one hop at a time, and the loop stopped after five.
    expect(result.requests).toEqual(["/cat.png", "/to-cat", "/cat.png", "/to-file", ...Array(6).fill("/loop"), "/page"]);
    expect(result.saved).toEqual(["CAT", "CAT"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);
