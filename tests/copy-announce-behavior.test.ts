/**
 * Every copy button says what happened to screen readers, once, through the
 * app's one live region (announce.tsx): "Copied", or "Copy failed" when the
 * clipboard write is refused. Pressed in the real components in Electron:
 * code blocks (Markdown), turn actions, the response copy and selection menu
 * (Transcript), chart and table CSV, and the Market copy button. The region
 * is outside the chat, and the buttons look as they did.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const fence = "```";
const chart = { version: 1, kind: "category", title: "Daily visitors", categories: ["Mon", "Tue"], series: [{ type: "bar", name: "Current", data: [1, 2] }] };
const answer = `Here it is.\n\n${fence}js\nconsole.log("a")\n${fence}\n\n${fence}chart\n${JSON.stringify(chart)}\n${fence}`;
const table = { kind: "table", title: "Sales", mimeType: "application/vnd.agenc.table+json", size: 90, id: "b".repeat(64), digest: "b".repeat(64),
  data: { version: 1, title: "Sales", columns: [{ key: "name", label: "Name" }, { key: "value", label: "Value" }], rows: [{ name: "A", value: 1 }] } };

/** The copy buttons, by how a person reaches them. A selection row opens the menu first. */
const PATHS = [
  "code block", "code block in an answer", "chart CSV", "table CSV", "response copy",
  "selection Copy", "selection Copy message", "selection Copy as Markdown", "person copy", "answer copy", "market copy",
];

it("each copy button says Copied once, or Copy failed once, from one region outside the chat", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-copy-announce-"));
  try {
    await build({ stdin: { contents: `
      import React from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
      import './src/renderer/styles.css';
      import{Transcript}from'./src/renderer/src/components/Transcript.tsx';
      import{Markdown,TimelineAnswerContext}from'./src/renderer/src/components/Markdown.tsx';
      import{PersonActions,AnswerActions}from'./src/renderer/src/components/timeline/TurnActions.tsx';
      import{CopyButton}from'./src/renderer/src/components/market/parts.tsx';
      import{Announcer}from'./src/renderer/src/announce.tsx';
      window.copied=[];window.refuse=false;
      const write=async text=>{if(window.refuse)throw new Error('Write permission denied');window.copied.push(text)};
      window.agenc={platform:'darwin',terminalAvailable:async()=>false,readLocalPageTitle:async()=>null,clipboardWrite:write,
        displayArtifactRead:async()=>{throw new Error('not used')},displayArtifactAction:async()=>true};
      // Code blocks use the renderer's own clipboard; a hidden test window has no focus to grant it.
      Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:write}});
      const items=[{kind:'user',id:'u1',delivery:'committed',text:'Copy this for me'},{kind:'assistant',id:'a1',text:${JSON.stringify(answer)}},
        {kind:'tool',id:'tool-1',requestId:'call-1',toolName:'Reports',state:'done',settled:true,displayAttachments:[${JSON.stringify(table)}]},
        {kind:'turn-result',id:'r1',ok:true,text:'',durationMs:1200}];
      flushSync(()=>createRoot(document.getElementById('root')).render(<>
        <div className="app">
          <Transcript items={items} streaming={false} sessionKey="copy-announce"/>
          <div className="answer-look"><TimelineAnswerContext.Provider value={true}><Markdown text={${JSON.stringify(`${fence}sh\nls\n${fence}`)}}/></TimelineAnswerContext.Provider></div>
          <PersonActions text="Sent words"/><AnswerActions copy="Answer words" latest/>
          <CopyButton text="example.test"/>
        </div>
        <Announcer/>
      </>));
      const region=document.querySelector('#root > [role=status][aria-live=polite][aria-atomic=true]');
      window.heard=[];
      new MutationObserver(()=>window.heard.push(region.textContent)).observe(region,{childList:true,characterData:true,subtree:true});
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const button=(selector,text)=>[...document.querySelectorAll(selector)].find(b=>text===undefined||b.textContent===text);
      const select=async()=>{
        const node=document.querySelector('.msg-user-text');const range=document.createRange();range.selectNodeContents(node);
        const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
        node.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));await wait(60);
      };
      const find={
        'code block':()=>button('.transcript .code-copy'),
        'code block in an answer':()=>button('.answer-look .code-header .code-copy'),
        'chart CSV':()=>button('.rich-chart-actions button:last-child'),
        'table CSV':()=>button('.display-table-toolbar button'),
        'response copy':()=>button('.msg-done .msg-action'),
        'person copy':()=>button('.tl-person-actions .tl-action'),
        'answer copy':()=>button('.tl-answer-actions .tl-action'),
        'market copy':()=>button('.market-button'),
      };
      window.press=async name=>{
        // The selection menu closes 450 ms after a press.
        await wait(500);
        let target;
        if(name.startsWith('selection ')){await select();target=button('.sel-menu-item',name.slice(10));}
        else target=find[name]();
        if(!target)return {missing:true};
        window.heard=[];const copies=window.copied.length;
        target.click();await wait(250);
        return {heard:window.heard.filter(Boolean),emptiedFirst:window.heard[0]==='',copied:window.copied.length-copies};
      };
      window.place=()=>({regions:document.querySelectorAll('#root > [role=status]').length,
        outsideChat:!region.closest('.transcript,.md,.app'),hidden:getComputedStyle(region).position==='absolute'&&region.getBoundingClientRect().width<=1});
    `, sourcefile: "copy-announce-harness.jsx", loader: "jsx", resolveDir: repo }, bundle: true, outfile: join(dir, "renderer.js"), format: "iife",
    platform: "browser", logLevel: "silent", loader: { ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}#root{display:flex;flex-direction:column}.transcript{flex:1;min-height:0}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.COPY_ANNOUNCE_PROFILE);
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:900,height:1100,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()');
        try{await win.loadFile(path.join(process.env.COPY_ANNOUNCE_DIR,'index.html'));await new Promise(resolve=>setTimeout(resolve,300));
          const paths=JSON.parse(process.env.COPY_ANNOUNCE_PATHS);const worked={},refused={};
          for(const name of paths)worked[name]=await js('return window.press('+JSON.stringify(name)+')');
          const again=await js('return window.press("market copy")');
          await js('window.refuse=true');
          for(const name of paths)refused[name]=await js('return window.press('+JSON.stringify(name)+')');
          process.stdout.write('COPY_ANNOUNCE:'+JSON.stringify({worked,again,refused,place:await js('return window.place()')})+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1)} });
    `);
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo, env: { ...process.env, COPY_ANNOUNCE_PROFILE: join(dir, "profile"), COPY_ANNOUNCE_DIR: dir, COPY_ANNOUNCE_PATHS: JSON.stringify(PATHS) }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Copy announce UI timed out: ${error}`)); }, 70000);
      child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", e => { clearTimeout(timeout); reject(e); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Copy announce UI exited ${code}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("COPY_ANNOUNCE:"))!.slice(14));
    for (const name of PATHS) {
      expect({ name, ...result.worked[name] }).toMatchObject({ name, heard: ["Copied"], copied: 1 });
      expect({ name, ...result.refused[name] }).toMatchObject({ name, heard: ["Copy failed"], copied: 0 });
    }
    // The same button again: the region empties first, so "Copied" is read a second time.
    expect(result.again).toMatchObject({ heard: ["Copied"], emptiedFirst: true });
    expect(result.place).toEqual({ regions: 1, outsideChat: true, hidden: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 80000);
