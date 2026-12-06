import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl9qL0AAAAASUVORK5CYII=";
const imageBytes = Buffer.from(png, "base64");
const imageId = createHash("sha256").update(imageBytes).digest("hex");
const fileId = createHash("sha256").update("name,value\nA,1\n").digest("hex");
const entry = (kind: string, title: string, mimeType: string, size: number, id: string, data?: unknown) => ({ kind, title, mimeType, size, id, digest: id, ...(data === undefined ? {} : { data }) });
const attachments = [
  entry("chart", "Price", "application/vnd.agenc.chart+json", 120, "a".repeat(64), { version: 1, kind: "timeseries", title: "Price", series: [{ name: "Close", type: "line", data: [{ time: "2026-09-23", value: 2 }] }] }),
  entry("table", "Wide sales table", "application/vnd.agenc.table+json", 150, "b".repeat(64), { version: 1, title: "Wide sales table", columns: [{ key: "name", label: "Very long product description" }, { key: "value", label: "Revenue", format: "currency:USD" }], rows: [{ name: "A very long product name that tests horizontal scrolling", value: 1234.5 }] }),
  entry("image", "Sample image", "image/png", imageBytes.length, imageId),
  entry("file", "report.csv", "text/csv", 15, fileId),
];

it("renders all four display attachments at 360 and 760 px in light and dark without transcript overflow", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-display-ui-"));
  const keep = process.env.AGENC_KEEP_DISPLAY_UI_ARTIFACTS === "1";
  try {
    await build({ stdin: { contents: `
      import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
      import './src/renderer/styles.css';import{Transcript}from'./src/renderer/src/components/Transcript.tsx';
      const png=${JSON.stringify(png)}, imageId=${JSON.stringify(imageId)};
      window.actions=[];window.copied='';
      window.agenc={platform:'darwin',terminalAvailable:async()=>false,clipboardWrite:async text=>{window.copied=text},
        displayArtifactRead:async(sessionId,request)=>{if(sessionId!=='session-display'||request?.id!==imageId||request.kind!=='image'||request.mimeType!=='image/png'||request.title!=='Sample image')throw Error('wrong occurrence');return{kind:'image',mimeType:'image/png',size:68,data:png,title:'Sample image'}},
        displayArtifactAction:async(sessionId,request,action)=>{window.actions.push({sessionId,id:request?.id,kind:request?.kind,title:request?.title,action});return true}};
      const items=[{kind:'tool',id:'tool-1',requestId:'call-1',toolName:'Reports',state:'done',settled:true,displayAttachments:${JSON.stringify(attachments)}}];
      flushSync(()=>createRoot(document.getElementById('root')).render(React.createElement(Transcript,{items,streaming:false,sessionKey:'session-display'})));
      window.displaySnapshot=()=>({count:document.querySelectorAll('.display-attachment').length,charts:document.querySelectorAll('.financial-chart').length,
        tables:document.querySelectorAll('.display-table table').length,images:document.querySelectorAll('.display-attachment-image img[src^="blob:"]').length,
        files:document.querySelectorAll('.display-file-card').length,notices:document.querySelectorAll('.display-attachment-notice').length,
        noOverflow:document.querySelector('.transcript').scrollWidth<=document.querySelector('.transcript').clientWidth+1});
    `, sourcefile: "display-attachments-harness.jsx", loader: "jsx", resolveDir: repo }, bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent", loader: { ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data: blob:"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}.transcript{flex:1;min-height:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.DISPLAY_UI_PROFILE);
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:760,height:850,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()');const settle=()=>new Promise(resolve=>setTimeout(resolve,180));
        try{await win.loadFile(path.join(process.env.DISPLAY_UI_DIR,'index.html'));await settle();const cases=[];
          for(const width of [360,760])for(const theme of ['','theme-dark']){win.setContentSize(width,850);await js('document.documentElement.className='+JSON.stringify('platform-mac '+theme));await settle();cases.push({width,theme,...await js('return window.displaySnapshot()')});}
          await js('document.querySelector(".display-attachment-image").click()');await settle();const lightbox=await js('return !!document.querySelector(".media-lightbox img[src^="+String.fromCharCode(34)+"blob:"+String.fromCharCode(34)+"]")');
          await js('document.querySelector(".display-table-toolbar button").click();document.querySelector(".display-file-actions button").click()');await settle();
          const actions=await js('return {actions:window.actions,copied:window.copied,fileOpen:!!document.querySelector(".display-file-actions button:nth-child(2)")}');
          process.stdout.write('DISPLAY_UI:'+JSON.stringify({cases,lightbox,actions})+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1)} });
    `);
    if (process.env.AGENC_DISPLAY_UI_BUNDLE_ONLY === "1") return;
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo, env: { ...process.env, DISPLAY_UI_PROFILE: join(dir, "profile"), DISPLAY_UI_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Display UI timed out: ${error}`)); }, 25000);
      child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", e => { clearTimeout(timeout); reject(e); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Display UI exited ${code}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("DISPLAY_UI:"))!.slice(11));
    for (const item of result.cases) expect(item).toMatchObject({ count: 4, charts: 1, tables: 1, images: 1, files: 1, notices: 0, noOverflow: true });
    expect(result.lightbox).toBe(true);
    expect(result.actions).toMatchObject({ fileOpen: false, actions: [{ sessionId: "session-display", id: fileId, kind: "file", title: "report.csv", action: "reveal" }] });
    expect(result.actions.copied).toContain("Revenue");
    if (keep) console.log(`Display UI screenshots: ${dir}`);
  } finally { if (!keep) await rm(dir, { recursive: true, force: true }); }
}, 30000);
