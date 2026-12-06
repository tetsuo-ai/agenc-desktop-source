// Same Electron launcher as the full Market walkthrough, using a real built wallet in an isolated Node process.
const { app, BrowserWindow, ipcMain } = require("electron");
const { buildSync } = require("esbuild");
const { spawn } = require("node:child_process");
const { mkdtempSync, writeFileSync, existsSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const assert = require("node:assert/strict");
const { once } = require("node:events");

const profile = mkdtempSync(join(tmpdir(), "market-child-live-"));
const repo = resolve(__dirname, "../../..");
const protocol = resolve(process.env.AGENC_PROTOCOL_DIR ?? join(repo, "../protocol"));
app.setPath("userData", profile);
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
async function check() {
  const worker = spawn(
    "node",
    [
      "--import",
      join(protocol, "node_modules/tsx/dist/loader.mjs"),
      join(protocol, "packages/agenc-wallet/tests-e2e/child-hire-live.ts"),
    ],
    { cwd: protocol, stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  const pending = new Map();
  let id = 0;
  const ready = new Promise((ok, fail) => {
    worker.once("error", fail);
    worker.once("exit", (code) => {
      fail(new Error("Practice wallet exited " + code));
      for (const p of pending.values()) p.fail(new Error("Practice wallet closed"));
    });
    worker.on("message", (m) => {
      if (m.ready) return ok();
      const p = pending.get(m.id);
      if (p) {
        pending.delete(m.id);
        m.error ? p.fail(new Error(m.error)) : p.ok(m.result);
      }
    });
  });
  const call = (method, params = {}) =>
    new Promise((ok, fail) => {
      pending.set(++id, { ok, fail });
      worker.send({ id, method, params });
    });
  let win;
  try {
    await ready;
    const { grant, request } = await call("fixture");
    const adapter = join(profile, "adapter.cjs");
    buildSync({
      entryPoints: [join(repo, "src/main/market/jobRoom/childHire.ts")],
      outfile: adapter,
      bundle: true,
      platform: "node",
      format: "cjs",
    });
    const { createChildRoomHooks, readRoomChildResult } = require(adapter);
    const view = () => call("child.timeline", { parentTask: grant.parentTask });
    let starts;
    const hooks = createChildRoomHooks({
      grant: async () => grant,
      request: (grant, request) => call("child.request", { grant, request }),
      timeline: view,
      park: (_grant, key) => call("park", { key }),
      delivery: (grant) => readRoomChildResult(call, grant),
      importForRoom: (_grant, result) => call("stage", { result }),
      acknowledgeImport: (grant, receipt) => call("child.imported", { grant, receipt }),
      resumeOnce: async (_grant, receipt) => {
        starts = await call("resume", { receipt });
      },
    });
    async function exerciseRoom(requestSupplier) {
      await requestSupplier(request);
      const initial = await view();
      await requestSupplier(request);
      assert.equal((await view()).quote.id, initial.quote.id);
      assert.equal(await hooks.resume(), true);
      return initial;
    }
    let initial;
    if (process.env.AGENC_CHILD_ROOM_MCP === "1") {
      const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
      const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
      const roomRoot = resolve(process.env.AGENC_ROOM_DESKTOP_DIR || repo);
      const bundled = join(profile, "room-tool.cjs");
      buildSync({
        entryPoints: [join(roomRoot, "src/main/market/jobRoom/toolServer.ts")],
        outfile: bundled,
        bundle: true,
        platform: "node",
        format: "cjs",
      });
      // Only request_supplier is exercised. No guest command or VM is started.
      const tool = await require(bundled).startRoomToolServer(
        {},
        { remainingSecs: () => 600, supplier: (input) => hooks.request(input) },
      );
      const client = new Client({ name: "supplier-room-check", version: "1" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(tool.endpoint), {
            requestInit: { headers: { Authorization: "Bearer " + tool.token } },
          }),
        );
        const names = (await client.listTools()).tools.map((t) => t.name);
        assert.ok(names.includes("request_supplier"));
        assert.ok(!names.some((name) => name.startsWith("child.")));
        initial = await exerciseRoom(async (input) => {
          const reply = await client.callTool({ name: "request_supplier", arguments: input });
          assert.ok(!reply.isError, JSON.stringify(reply.content));
        });
      } finally {
        await client.close();
        await tool.close();
      }
    } else initial = await exerciseRoom((input) => hooks.request(input));
    const ui = join(profile, "ui.js");
    buildSync({
      entryPoints: [join(__dirname, "renderer.tsx")],
      outfile: ui,
      jsx: "automatic",
      bundle: true,
      platform: "browser",
    });
    writeFileSync(
      join(profile, "index.html"),
      "<!doctype html><meta charset=utf-8><div id=root></div><script src=ui.js></script>",
    );
    win = new BrowserWindow({
      show: false,
      width: 1000,
      height: 1100,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: join(__dirname, "preload.cjs"),
      },
    });
    let notify,
      opened = [];
    ipcMain.handle("supplier-view", view);
    ipcMain.handle("supplier-refresh", (_e, quoteId) =>
      call("child.refresh", { parentTask: grant.parentTask, quoteId }),
    );
    ipcMain.handle("supplier-decide", async (_event, quoteId, approve) => {
      const v = await call("child.decide", { parentTask: grant.parentTask, quoteId, approve });
      notify(v);
      return v;
    });
    ipcMain.on("supplier-open", (_event, id) => opened.push(id));
    const visible = async (text) => {
      for (let i = 0; i < 150; i++) {
        if ((await win.webContents.executeJavaScript("document.body.innerText")).includes(text)) return;
        await new Promise((ok) => setTimeout(ok, 40));
      }
      throw new Error("Missing card text: " + text);
    };
    await win.loadFile(join(profile, "index.html"));
    await visible("Approve supplier hire");
    await visible("Maximum debit");
    const approved = new Promise((ok) => {
      notify = ok;
    });
    await win.webContents.executeJavaScript(
      "Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Approve supplier hire').click()",
    );
    const funded = await approved;
    assert.ok(funded.child.task);
    assert.notEqual(funded.child.task, funded.parent.task);
    assert.equal(await call("work"), 1);
    assert.equal(await hooks.resume(), true);
    await hooks.resume();
    assert.equal(starts, 1);
    const end = await call("settle");
    assert.equal(end.child.status, "paid");
    assert.equal(end.parent.status, "paid");
    await win.loadFile(join(profile, "index.html"));
    await visible("Verified delivery imported");
    await win.webContents.executeJavaScript(
      "Array.from(document.querySelectorAll('button')).filter(b=>b.textContent.startsWith('Open ')).forEach(b=>b.click())",
    );
    await new Promise((ok) => setTimeout(ok, 50));
    assert.deepEqual(opened, [end.parent.jobId, end.child.jobId]);
    if (process.env.AGENC_MARKET_CAPTURES && existsSync(process.env.AGENC_MARKET_CAPTURES)) {
      writeFileSync(
        join(process.env.AGENC_MARKET_CAPTURES, "supplier-receipts.png"),
        (await win.webContents.capturePage()).toPNG(),
      );
    }
    console.log(
      "Paid supplier check passed. One key, one supplier escrow, one resumed parent run and two paid receipts.",
    );
  } finally {
    win?.destroy();
    if (worker.connected) {
      const exit = once(worker, "exit");
      await call("close");
      await exit;
    }
  }
}
app
  .whenReady()
  .then(check)
  .then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
