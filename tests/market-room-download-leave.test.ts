/**
 * A room download belongs to the main process, not to Settings (0.1.23).
 * On 0.1.22 an automation opened Settings > Market again and again while
 * Claude Code's room came down. Here Settings > Market runs in an offscreen
 * Electron window against a stand-in main process whose download goes on by
 * its own clock: the person starts the download, leaves Settings, comes back,
 * leaves and comes back again quickly. Leaving never cancels it or starts a
 * second one, and coming back shows how far it is, then that it is installed.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const PAGE = String.raw`
  import React from 'react';
  import {createRoot} from 'react-dom/client';
  import {flushSync} from 'react-dom';
  import {MarketSettings} from './src/renderer/src/components/market/MarketSettings.tsx';
  const MB = 1024 * 1024, total = 153 * MB;
  // The main process as Settings sees it. Its download runs on its own clock, whoever listens.
  const main = {received: 0, running: false, installed: false, calls: [], listeners: new Set(), timer: null};
  const image = () => ({id: 'claude-code', group: 'claude', name: 'Claude Code', installed: main.installed, hasFiles: main.installed,
    bytes: total, have: main.running || main.installed ? 0 : main.received,
    ...(main.running ? {progress: {phase: 'downloading', received: main.received, total}} : {})});
  const state = () => ({takeJobs: false, environment: null, effective: 'off', room: {available: true},
    paidAgent: {choice: 'core', available: main.installed, images: [image()]}});
  const tick = () => {
    main.received = Math.min(total, main.received + MB);
    if (main.received >= total) { main.running = false; main.installed = true; clearInterval(main.timer); }
    for (const listener of main.listeners) listener(state());
  };
  window.agenc = {platform: 'darwin',
    marketConnection: async () => ({saved: null, environment: null}),
    marketEarning: async () => state(),
    onMarketEarning: (listener) => { main.listeners.add(listener); return () => main.listeners.delete(listener); },
    marketAgentRoomImage: async (action, id) => {
      main.calls.push([action, id]);
      if (action === 'download' && !main.running && !main.installed) { main.running = true; main.timer = setInterval(tick, 50); }
      if (action === 'cancel' && main.running) { main.running = false; clearInterval(main.timer); }
      return {ok: true, state: state()};
    },
    marketSetPaidAgent: async (choice) => { main.calls.push(['choose', choice]); return {ok: true, state: state()}; }};
  const root = createRoot(document.getElementById('root'));
  const open = () => flushSync(() => root.render(<MarketSettings/>));
  const leave = () => flushSync(() => root.render(<p>a chat</p>));
  const choose = (value) => {
    const select = document.querySelector('.market-paid-agent select');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
    select.dispatchEvent(new Event('change', {bubbles: true}));
  };
  const press = (text) => {
    const button = [...document.querySelectorAll('button')].find((node) => node.textContent.trim() === text);
    if (!button) throw Error('No button ' + text);
    button.click();
  };
  const snap = () => {
    const row = document.querySelector('.market-agent-image[data-image="claude-code"]');
    return {open: document.querySelector('.market-settings') !== null, row: row !== null,
      status: row?.querySelector('[role=status]')?.textContent ?? null,
      desc: row?.querySelector('p.setting-desc')?.textContent ?? null,
      error: row?.querySelector('[role=alert]')?.textContent ?? null,
      buttons: [...(row?.querySelectorAll('button') ?? [])].map((node) => node.textContent.trim()),
      calls: [...main.calls], listeners: main.listeners.size, mainReceived: main.received, running: main.running, installed: main.installed};
  };
  window.fixture = {open, leave, choose, press, snap};
  open();
`;

const DRIVE = String.raw`
  await call('choose', 'claude-code');
  result.offered = await snap();
  await call('press', "Download Claude Code's room (153 MB)");
  await wait(300);
  result.started = await snap();
  // Away from Settings: the download goes on.
  await call('leave');
  result.left = await snap();
  await wait(500);
  result.away = await snap();
  // Back: the row shows how far it is now.
  await call('open');
  await wait(150);
  result.back = await snap();
  // Away and back, again and again, as quickly as an automation does it.
  for (let i = 0; i < 4; i++) { await call('leave'); await call('open'); }
  await wait(150);
  result.flicked = await snap();
  await call('leave');
  for (let i = 0; i < 100 && !(await snap()).installed; i++) await wait(100);
  await call('open');
  await wait(150);
  result.done = await snap();
`;

it("keeps a room download going while Settings is left and opened again, and shows its progress on coming back", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-room-download-leave-"));
  const profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: PAGE, resolveDir: repo, sourcefile: "room-download-leave-fixture.jsx", loader: "jsx" }, bundle: true,
      platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app, BrowserWindow} = require('electron');
      app.setPath('userData', process.env.FIXTURE_PROFILE); app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async () => {
        const win = new BrowserWindow({width: 900, height: 700, show: false,
          webPreferences: {sandbox: true, nodeIntegration: false, contextIsolation: true, offscreen: true, backgroundThrottling: false}});
        const errors = [];
        win.webContents.session.webRequest.onBeforeRequest((request, cb) => cb({cancel: /^(https?|wss?):/i.test(request.url)}));
        win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(message); });
        const js = (source) => win.webContents.executeJavaScript('(()=>{' + source + '})()', true);
        const wait = (ms = 90) => new Promise((done) => setTimeout(done, ms));
        const call = async (name, ...args) => { await js('return window.fixture.' + name + '(' + args.map((arg) => JSON.stringify(arg)).join(',') + ');'); await wait(); };
        const snap = () => js('return window.fixture.snap();');
        try {
          await win.loadFile(process.env.FIXTURE_HTML); await wait(200);
          const result = {};
          ${DRIVE}
          await new Promise((done) => process.stdout.write('FIXTURE_RESULT:' + JSON.stringify({...result, errors}) + '\n', done));
        } catch (error) { process.stderr.write(String(error.stack || error) + '\n'); app.exit(1); return; }
        finally { if (!win.isDestroyed()) win.destroy(); }
        app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], {
        cwd: repo,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", FIXTURE_PROFILE: profile, FIXTURE_HTML: join(directory, "index.html") },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("room download fixture timed out: " + stderr)); }, 60_000);
      child.stdout.on("data", (data) => { stdout += String(data); });
      child.stderr.on("data", (data) => { stderr += String(data); });
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("close", (code) => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`room download fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find((row) => row.startsWith("FIXTURE_RESULT:"));
    if (!line) throw Error("Missing fixture result: " + output);
    const result = JSON.parse(line.slice("FIXTURE_RESULT:".length));
    const downloaded = (status: string | null): number => Number(/^Downloading (\d+) MB of 153 MB\.$/.exec(status ?? "")?.[1] ?? NaN);

    // Claude Code chosen while its room is missing: the row offers the room first.
    expect(result.offered.buttons).toContain("Download Claude Code's room (153 MB)");
    expect(result.started.running).toBe(true);
    expect(downloaded(result.started.status)).toBeGreaterThan(0);
    expect(result.started.buttons).toEqual(["Cancel download"]);
    // Leaving Settings stops listening, nothing more: the download goes on in the main process.
    expect(result.left).toMatchObject({ open: false, listeners: 0, running: true });
    expect(result.away.running).toBe(true);
    expect(result.away.mainReceived).toBeGreaterThan(result.left.mainReceived);
    // Coming back shows how far it is now, with its Cancel.
    expect(result.back.open).toBe(true);
    expect(downloaded(result.back.status)).toBeGreaterThanOrEqual(Math.floor(result.away.mainReceived / (1024 * 1024)));
    expect(downloaded(result.back.status)).toBeGreaterThan(downloaded(result.started.status));
    expect(result.back.buttons).toEqual(["Cancel download"]);
    expect(result.back.listeners).toBe(1);
    // Away and back again and again: still the one download, still showing.
    expect(result.flicked.running).toBe(true);
    expect(downloaded(result.flicked.status)).toBeGreaterThanOrEqual(downloaded(result.back.status));
    expect(result.flicked.listeners).toBe(1);
    // It ended while Settings was closed, and Settings shows the room installed.
    expect(result.done).toMatchObject({ installed: true, running: false, status: null, error: null, desc: "Installed on this computer." });
    // The only room action Settings ever asked for was the one download: never a cancel, never a second start.
    expect(result.done.calls.filter(([action]: [string]) => action !== "choose")).toEqual([["download", "claude-code"]]);
    expect(result.errors).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 90_000);
