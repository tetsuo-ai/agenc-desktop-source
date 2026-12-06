import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "../../../..");

// Error boundaries do not catch server-render errors. Exercise React's client
// renderer on the Linux test host, with its own Chromium profile.
it.skipIf(process.platform !== "linux")("contains a Markdown render failure and preserves adjacent messages and controls", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-message-boundary-"));
  const profile = join(directory, "profile");
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {Markdown} from './src/renderer/src/components/Markdown.tsx';
      import './src/renderer/styles.css';
      const root=createRoot(document.getElementById('root'));
      const logs=[];
      const originalError=console.error;
      console.error=(...args)=>{logs.push(String(args[0]));originalError(...args)};
      let clicks=0;
      function show(id,broken){
        flushSync(()=>root.render(<>
          <button id="shell-control" onClick={()=>clicks++}>New chat</button>
          <Markdown text="Neighbor survives" runMessageId="neighbor"/>
          <Markdown text={String.fromCharCode(96)+'note.txt'+String.fromCharCode(96)} runSessionId="session" runMessageId={id}
            filePaths={{'note.txt':{path:broken?null:'/workspace/note.txt',media:false}}}/>
        </>));
      }
      window.fixture={show,logs,getClicks:()=>clicks};
      show('broken',true);
    `, resolveDir: repo, sourcefile: "message-boundary.jsx", loader: "jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.BOUNDARY_PROFILE);
      app.whenReady().then(async()=>{
        let win;
        try{
          win=new BrowserWindow({show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
          await win.loadFile(process.env.BOUNDARY_HTML);
          const result=await win.webContents.executeJavaScript('(()=>{'+
            'const root=document.getElementById("root"),notice=root.querySelector(".notice-line.err");'+
            'const initial={fallback:notice?.textContent,neighbor:root.textContent.includes("Neighbor survives"),logs:window.fixture.logs.slice()};'+
            'const themes=["theme-dark","theme-glass"].map(theme=>{document.documentElement.className=theme;const style=getComputedStyle(notice);return {theme,display:style.display,color:style.color,height:notice.getBoundingClientRect().height}});'+
            'document.getElementById("shell-control").click();'+
            'window.fixture.show("broken",false);const sameMessage=!!root.querySelector(".notice-line.err");'+
            'window.fixture.show("next-message",false);'+
            'return {initial,themes,sameMessage,clicks:window.fixture.getClicks(),recovered:!root.querySelector(".notice-line.err"),file:root.querySelector(".message-file-link")?.textContent,neighbor:root.textContent.includes("Neighbor survives")};'+
            '})()');
          await new Promise(done=>process.stdout.write('BOUNDARY_RESULT:'+JSON.stringify(result)+'\n',done));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(win&&!win.isDestroyed())win.destroy()}
        app.quit();
      });
    `);
    const electron = createRequire(import.meta.url)("electron") as string;
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", join(directory, "main.cjs")], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", BOUNDARY_PROFILE: profile, BOUNDARY_HTML: join(directory, "index.html") },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("Boundary fixture timed out: " + stderr)); }, 25_000);
      child.stdout.on("data", data => { stdout += String(data); });
      child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(new Error(stderr)); });
    });
    const result = JSON.parse(output.split("BOUNDARY_RESULT:")[1]!.trim());
    expect(result.initial.fallback).toBe("This message could not be displayed.");
    expect(result.initial.neighbor).toBe(true);
    expect(result.initial.logs).toContain("[transcript] Message rendering failed");
    expect(result.clicks).toBe(1);
    expect(result.sameMessage).toBe(true);
    expect(result.recovered).toBe(true);
    expect(result.file).toBe("note.txt");
    expect(result.neighbor).toBe(true);
    for (const theme of result.themes) {
      expect(theme.display).not.toBe("none");
      expect(theme.height).toBeGreaterThan(0);
      expect(theme.color).not.toBe("rgba(0, 0, 0, 0)");
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 40_000);
