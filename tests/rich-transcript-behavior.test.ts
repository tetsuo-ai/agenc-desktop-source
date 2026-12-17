import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const example = [
  "### Positive diagonal entries are not enough",
  "A symmetric matrix is positive definite when $x^T A x > 0$ for every nonzero $x$.",
  String.raw`$$A=\begin{pmatrix}1 & 2 \\ 2 & 1\end{pmatrix},\qquad \lambda_1=3,\quad\lambda_2=-1$$`,
  String.raw`For example, $x=(1,-1)^T$ gives $x^T A x=-2$. Also, $\int_0^1 t^2\,dt=\frac{1}{3}$.`,
  "```chart",
  JSON.stringify({ version: 1, kind: "timeseries", title: "Eigenvalues of A", series: [{ type: "line", name: "Eigenvalue", data: [{ time: "2026-09-22", value: 3 }, { time: "2026-09-23", value: -1 }] }] }),
  "```",
  "```mermaid", "flowchart LR", "A[Symmetric matrix] --> B{All eigenvalues positive?}", "B -->|Yes| C[Positive definite]", "B -->|No| D[Not positive definite]", "```",
].join("\n\n");

it("renders rich content in the real Transcript, survives streaming and narrow themes without executing content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-rich-transcript-"));
  const profile = join(dir, "profile");
  const keep = process.env.AGENC_KEEP_RICH_UI_ARTIFACTS === "1";
  try {
    await build({
      stdin: { contents: `
        import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
        import './src/renderer/styles.css';
        import {Transcript} from './src/renderer/src/components/Transcript.tsx';
        const root=createRoot(document.getElementById('root'));
        window.agenc={clipboardWrite:async()=>{}, readLocalPageTitle:async()=>null};
        window.checkSentCopy=async timeline=>{
          const text=Array.from({length:30},(_,i)=>'line '+i).join(String.fromCharCode(10));
          let copied;
          window.agenc.clipboardWrite=async value=>{copied=value;};
          const items=[{kind:'user',id:'sent',delivery:'committed',text}];
          flushSync(()=>root.render(<Transcript key={String(timeline)} items={items} streaming={false} sessionKey="sent" findInChat timeline={timeline}/>));
          const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
          await wait(150);
          const node=document.querySelector('.msg-user-text');
          const toggle=node.nextElementSibling;
          const results=[];
          for(const expanded of [false,true]){
            copied=null;
            const range=document.createRange();
            range.selectNodeContents(node);
            range.setEnd(node.firstChild,3);
            const selection=window.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
            await wait(100);
            [...document.querySelectorAll('.sel-menu-item')].find(b=>b.textContent==='Copy message').click();
            results.push({label:toggle.textContent,expanded:toggle.getAttribute('aria-expanded'),
              clipped:node.scrollHeight>node.clientHeight,complete:copied===text});
            await wait(500);
            toggle.click();
            await wait(100);
          }
          window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}));
          const field=document.querySelector('.chat-find-host input');
          field.value='line 29';
          field.dispatchEvent(new Event('input',{bubbles:true}));
          await wait(150);
          return {results,found:toggle.getAttribute('aria-expanded')};
        };
        window.richRender=(text,live=false)=>flushSync(()=>root.render(React.createElement(Transcript,{items:[{kind:'assistant',id:'rich-answer',text}],streaming:live,sessionKey:'rich-test',cwd:'/tmp/rich-fixture',onRetry:()=>true})));
        window.richRender(${JSON.stringify(example)});
        window.richSnapshot=()=>{
          const math=document.querySelector('math[display="block"]');const rows=[...document.querySelectorAll('mtable mtr')].map(el=>el.getBoundingClientRect());
          const frac=document.querySelector('mfrac');const parts=frac?[...frac.children].map(el=>el.getBoundingClientRect()):[];
          const transcript=document.querySelector('.transcript');
          return {math:document.querySelectorAll('math').length,namespace:math?.namespaceURI,matrixRows:rows.length,matrixStacked:rows.length===2&&rows[1].y>rows[0].y,
            fractionStacked:parts.length===2&&parts[1].y>parts[0].y,chart:document.querySelectorAll('.financial-chart-plot').length,diagram:document.querySelectorAll('.rich-diagram-viewport svg').length,
            pending:document.querySelectorAll('.rich-content-pending').length,noOverflow:transcript.scrollWidth<=transcript.clientWidth+1,
            active:document.querySelectorAll('iframe,img,video,audio,object,embed,a[href^="javascript:"],.msg-assistant script').length,
            diagramScrolls:document.querySelector('.rich-diagram-viewport')?.scrollWidth>document.querySelector('.rich-diagram-viewport')?.clientWidth,
            color:math?getComputedStyle(math).color:null};
        };
      `, loader: "jsx", sourcefile: "rich-transcript-harness.jsx", resolveDir: repo },
      bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "dataurl" },
    });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}#root{max-width:880px;margin:auto;display:flex;flex-direction:column}.transcript{flex:1}.msg-assistant{font-size:14px}.transcript-inner{padding:20px 24px!important}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');const fs=require('node:fs');const path=require('node:path');
      app.setPath('userData',process.env.RICH_UI_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:920,height:1250,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
        const requests=[];win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{if(/^(https?:|agenc-media:)/.test(details.url)){requests.push(details.url);callback({cancel:true});}else callback({});});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()');
        const settle=()=>new Promise(resolve=>setTimeout(resolve,130));
        try{
          await win.loadFile(path.join(process.env.RICH_UI_DIR,'index.html'));await settle();
          const cases=[];
          for(const theme of ['theme-dark','','theme-glass','theme-dark theme-glass']){
            await js('document.documentElement.className='+JSON.stringify('platform-mac '+theme)+';');await settle();
            cases.push({theme,...await js('return window.richSnapshot();')});
            if(theme==='theme-dark'||theme==='')fs.writeFileSync(path.join(process.env.RICH_UI_DIR,theme?'dark.png':'light.png'),(await win.webContents.capturePage()).toPNG());
          }
          win.setContentSize(360,850);await settle();const narrow=await js('return window.richSnapshot();');
          await js('document.querySelector(\'[aria-label="Show diagram at 100 percent"]\').click();');await settle();const zoomed=await js('return window.richSnapshot();');
          await js('document.querySelector(\'[aria-label="Fit diagram to view"]\').click();');await settle();const refitted=await js('return window.richSnapshot();');
          await js('window.richRender('+JSON.stringify('$$A=\\begin{pmatrix}1 &')+',true);');await settle();const partial=await js('return window.richSnapshot();');
          await js('window.richRender('+JSON.stringify('$$A=\\begin{pmatrix}1 & 2 \\\\ 2 & 1\\end{pmatrix}$$')+',false);');await settle();const complete=await js('return window.richSnapshot();');
          const fence=String.fromCharCode(96).repeat(3);
          const hostile=fence+'chart\n'+JSON.stringify({version:1,kind:'timeseries',title:'![trap](/tmp/never-read.png)',series:[{type:'line',name:'https://example.invalid/x.png',data:[{time:'2026-09-23',value:1}]}]})+'\n'+fence+'\n\n$$\\includegraphics{https://example.invalid/image.png}$$\n\n<script>window.__executed=true</script>';
          await js('window.richRender('+JSON.stringify(hostile)+',false);');await settle();const security=await js('return {...window.richSnapshot(),executed:window.__executed===true,chartTitle:document.querySelector(".financial-chart figcaption strong")?.textContent};');
          const sentCopy=[await js('return window.checkSentCopy(false)'),await js('return window.checkSentCopy(true)')];
          process.stdout.write('RICH_UI:'+JSON.stringify({cases,narrow,zoomed,refitted,partial,complete,security,requests,sentCopy})+'\n');
          app.quit();
        }catch(error){console.error(error);app.exit(1);}
      });
    `);
    if (process.env.AGENC_RICH_TRANSCRIPT_BUNDLE_ONLY === "1") return;
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo, env: { ...process.env, RICH_UI_PROFILE: profile, RICH_UI_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Rich UI timed out: ${error}`)); }, 25000);
      child.stdout.on("data", chunk => { output += String(chunk); });child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", e => { clearTimeout(timeout); reject(e); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Rich UI exited ${code}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("RICH_UI:"))!.slice(8));
    for (const entry of result.cases) expect(entry).toMatchObject({ math: 6, namespace: "http://www.w3.org/1998/Math/MathML", matrixRows: 2, matrixStacked: true, fractionStacked: true, chart: 1, diagram: 1, active: 0, pending: 0, noOverflow: true });
    expect(result.narrow).toMatchObject({ noOverflow: true, diagramScrolls: false });
    expect(result.zoomed).toMatchObject({ noOverflow: true, diagramScrolls: true });
    expect(result.refitted).toMatchObject({ noOverflow: true, diagramScrolls: false });
    expect(result.partial).toMatchObject({ math: 0, pending: 1 });
    expect(result.complete).toMatchObject({ math: 1, pending: 0, matrixStacked: true });
    expect(result.security).toMatchObject({ active: 0, executed: false, chart: 1, chartTitle: "![trap](/tmp/never-read.png)" });
    for (const states of result.sentCopy) expect(states).toEqual({ found: "true", results: [
      { label: "Show more", expanded: "false", clipped: true, complete: true },
      { label: "Show less", expanded: "true", clipped: false, complete: true },
    ] });
    expect(result.requests).toEqual([]);
    if (keep) console.log(`Rich UI screenshots: ${dir}`);
  } finally { if (!keep) await rm(dir, { recursive: true, force: true }); }
}, 30000);
