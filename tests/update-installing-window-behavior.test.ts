/**
 * The main window while an update installs, rendered in Electron: installing
 * stops Core on purpose (and the .deb's administrator password prompt waits
 * while it is stopped), so the window says what the install is doing, in the
 * update card's words, instead of "Daemon offline" and a Reconnect button the
 * app would refuse. When the install is cancelled or fails, the usual
 * connection state and its Reconnect come back with the reason.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

interface WindowSnapshot {
  readonly banner: string | null;
  readonly bannerRole: string | null;
  readonly bannerTone: "error" | "neutral" | null;
  readonly reconnectButtons: readonly string[];
  readonly sideConnection: string | null;
  readonly placeholder: string | null;
  readonly composerDisabled: boolean | null;
  readonly card: string | null;
}

const PASSWORD = "Waiting for the administrator password. Enter it in the prompt to install the update.";
const INSTALLING = "Installing AgenC 0.1.8.";
const RESTORING = "The update was not installed. Restoring the app connection…";
const DISMISSED = "The update was not installed because the password prompt was closed. Try again when you are ready to enter the password.";
const OFFLINE_PLACEHOLDER = "daemon offline, reconnect to continue";

async function runWindow(): Promise<Record<string, WindowSnapshot>> {
  const directory = await mkdtemp(join(tmpdir(), "agenc-update-installing-"));
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from 'react';
          import { createRoot } from 'react-dom/client';
          import { App } from './src/renderer/src/App.tsx';
          import { installDevMock } from './src/renderer/src/devMock.ts';
          import { applyTheme, loadSettings } from './src/renderer/src/settings.ts';
          import './src/renderer/styles.css';
          localStorage.clear();
          installDevMock();
          window.agenc.platform = 'linux';
          let update = { revision: 1, status: 'downloaded', currentVersion: '0.1.7', availableVersion: '0.1.8',
            releaseNotes: null, releaseDate: null, checkedAt: null, progress: null, message: null, canCheck: false,
            canDownload: false, canInstall: true, installMode: 'in-app', automaticChecks: true, downloadsAutomatically: true,
            channelKind: 'release' };
          const listeners = new Set();
          window.agenc.appUpdateState = async () => update;
          window.agenc.onAppUpdateState = (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
          const text = (node) => node ? node.textContent.replace(/\s+/g, ' ').trim() : null;
          // The error colour as this theme paints it, to tell an error banner from a neutral one.
          const errorColour = () => {
            const probe = document.createElement('span');
            probe.style.color = 'var(--err)';
            document.body.appendChild(probe);
            const colour = getComputedStyle(probe).color;
            probe.remove();
            return colour;
          };
          window.fixture = {
            update: (patch) => { update = { ...update, ...patch, revision: update.revision + 1 }; for (const listener of listeners) listener(update); },
            daemon: (status) => window.__mockEmit({ kind: 'daemon-status', status, detail: status === 'connected' ? null : 'app shutdown', uptimeMs: 0 }),
            snap: () => {
              const banner = document.querySelector('.offline-banner');
              const textarea = document.querySelector('.composer textarea');
              return {
                banner: text(banner),
                bannerRole: banner?.getAttribute('role') ?? null,
                bannerTone: banner === null ? null : getComputedStyle(banner).color === errorColour() ? 'error' : 'neutral',
                reconnectButtons: Array.from(document.querySelectorAll('button')).map(text).filter(label => /reconnect|connecting/i.test(label ?? '')),
                sideConnection: text(document.querySelector('.side-connection')),
                placeholder: textarea?.placeholder ?? null,
                composerDisabled: textarea ? textarea.disabled || textarea.readOnly || textarea.getAttribute('aria-disabled') === 'true' : null,
                card: text(document.querySelector('.sidebar-update-card')),
              };
            },
          };
          applyTheme(loadSettings());
          createRoot(document.getElementById('root')).render(<App />);
        `,
        resolveDir: repo, loader: "tsx", sourcefile: "update-installing-fixture.tsx",
      },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', process.env.INSTALLING_PROFILE);
      app.whenReady().then(async () => {
        const win = new BrowserWindow({ width: 1180, height: 820, show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
        win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
        const js = source => win.webContents.executeJavaScript('(() => {' + source + '})()', true);
        const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
        const until = async source => { for (let n = 0; n < 100; n++) { if (await js('return ' + source)) return; await pause(50); } throw Error('Timed out: ' + source); };
        const step = async (name, setup) => { await js(setup); await pause(250); result[name] = await js('return window.fixture.snap()'); };
        const result = {};
        try {
          await win.loadFile(process.env.INSTALLING_HTML);
          await until("document.querySelector('.composer textarea') !== null && document.querySelector('.sidebar-update-card') !== null");
          await step('offline', "window.fixture.daemon('disconnected')");
          await step('password', "window.fixture.update({ status: 'installing', canInstall: false, message: " + JSON.stringify(${JSON.stringify(PASSWORD)}) + " })");
          await step('installing', "window.fixture.update({ message: " + JSON.stringify(${JSON.stringify(INSTALLING)}) + " })");
          await step('restoring', "window.fixture.daemon('connecting'); window.fixture.update({ message: " + JSON.stringify(${JSON.stringify(RESTORING)}) + " })");
          await step('dismissed', "window.fixture.daemon('disconnected'); window.fixture.update({ status: 'downloaded', canInstall: true, message: " + JSON.stringify(${JSON.stringify(DISMISSED)}) + " })");
          await step('reconnected', "window.fixture.daemon('connected')");
          await step('relaunching', "window.fixture.update({ status: 'installing', canInstall: false, message: null }); window.fixture.daemon('disconnected')");
          await step('failed', "window.fixture.update({ status: 'error', message: 'The update could not be installed.' })");
          process.stdout.write('INSTALLING_RESULT:' + JSON.stringify(result) + '\n');
          app.quit();
        } catch (error) { process.stderr.write(String(error && error.stack ? error.stack : error) + ' ' + JSON.stringify(result)); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], {
        cwd: repo,
        env: { ...process.env, INSTALLING_PROFILE: join(directory, "profile"), INSTALLING_HTML: join(directory, "index.html") },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let log = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Update installing harness timed out: ${log}`)); }, 40_000);
      child.stdout.on("data", chunk => { log += String(chunk); });
      child.stderr.on("data", chunk => { log += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(log) : reject(new Error(log)); });
    });
    const line = output.split("\n").find(entry => entry.startsWith("INSTALLING_RESULT:"));
    if (line === undefined) throw new Error(`Missing result.\n${output}`);
    return JSON.parse(line.slice("INSTALLING_RESULT:".length)) as Record<string, WindowSnapshot>;
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

describe("the main window while an update installs", () => {
  it("says what the install is doing instead of offline, and gives the connection back when it stops", async () => {
    const result = await runWindow();

    // Core stopped for any other reason: the usual offline state and its Reconnect.
    expect(result.offline).toMatchObject({ bannerTone: "error", sideConnection: "Reconnect daemon", placeholder: OFFLINE_PLACEHOLDER });
    expect(result.offline!.banner).toContain("Daemon offline");
    expect([...result.offline!.reconnectButtons].sort()).toEqual(["Reconnect", "Reconnect daemon"]);

    // Installing: the card's words, no Reconnect anywhere, the composer says why it waits.
    for (const [name, words] of [["password", PASSWORD], ["installing", INSTALLING], ["restoring", RESTORING]] as const) {
      expect(result[name], name).toMatchObject({ banner: words, bannerRole: "status", bannerTone: "neutral", sideConnection: null, reconnectButtons: [] });
    }
    expect(result.password!.placeholder).toBe(PASSWORD);
    expect(result.password!.composerDisabled).toBe(true);
    expect(result.installing!.placeholder).toBe(INSTALLING);
    expect(result.password!.card).toContain(PASSWORD);

    // Cancelled: the reason on the card, and the usual offline state until Core is back.
    expect(result.dismissed).toMatchObject({ bannerTone: "error", sideConnection: "Reconnect daemon", placeholder: OFFLINE_PLACEHOLDER });
    expect(result.dismissed!.banner).toContain("Daemon offline");
    expect(result.dismissed!.card).toContain(DISMISSED);
    expect(result.reconnected).toMatchObject({ banner: null, sideConnection: null, reconnectButtons: [] });
    expect(result.reconnected!.placeholder).not.toBe(OFFLINE_PLACEHOLDER);

    // An install that says nothing (macOS, Windows) still reads as one, and a failed one gives the connection back.
    expect(result.relaunching).toMatchObject({ banner: "Relaunching to install AgenC 0.1.8.", bannerTone: "neutral", reconnectButtons: [] });
    expect(result.failed).toMatchObject({ bannerTone: "error", sideConnection: "Reconnect daemon" });
    expect(result.failed!.banner).toContain("Daemon offline");
  }, 50_000);
});
