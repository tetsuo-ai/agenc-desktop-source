import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it("folds long finished code blocks without moving what the reader sees", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-code-fold-"));
  try {
    await build({ stdin: { contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import './src/renderer/styles.css';import {Markdown} from './src/renderer/src/components/Markdown.tsx';
      import {attachFind} from './src/renderer/src/components/chatFind.ts';
      window.agenc={platform:'linux'};
      Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.copied=value;}}});
      const transcript=window.transcript=document.querySelector('.transcript');
      const root=createRoot(document.querySelector('.msg-assistant'));
      window.nl=String.fromCharCode(10);const tick=String.fromCharCode(96).repeat(3);
      window.code=(name,count,width=0)=>Array.from({length:count},(_,i)=>name+' '+(i+1)+(width?' '+'x'.repeat(width):'')).join(window.nl);
      window.codeFence=code=>tick+window.nl+code+window.nl+tick;
      window.show=(text,props={})=>flushSync(()=>root.render(React.createElement(Markdown,{key:props.key??'a',text,...props})));
      window.wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      window.state=()=>{
        const block=document.querySelector('.code-block'),pre=block.querySelector('pre'),button=block.querySelector('.code-fold');
        const lines=pre.querySelectorAll('.code-line'),box=pre.getBoundingClientRect();
        return {folded:block.classList.contains('code-folded'),button:button?.textContent??null,expanded:button?.getAttribute('aria-expanded')??null,
          controls:button?block.id===button.getAttribute('aria-controls'):null,
          cut:lines.length>26?{line25:lines[24].getBoundingClientRect().bottom<=box.bottom+1,line26:lines[25].getBoundingClientRect().bottom>box.bottom+1,line27:lines[26].getBoundingClientRect().top>=box.bottom-1}:null,
          clipped:pre.scrollHeight>pre.clientHeight+1,top:Math.round(block.getBoundingClientRect().top),
          below:Math.round(button?button.getBoundingClientRect().bottom:block.getBoundingClientRect().bottom)-Math.round(block.getBoundingClientRect().top)};
      };
      window.findText=query=>{
        window.dispatchEvent(new KeyboardEvent('keydown',{key:'f',ctrlKey:true,bubbles:true}));
        const field=document.querySelector('.find-host input');
        field.value=query;
        field.dispatchEvent(new Event('input',{bubbles:true}));
        return document.querySelector('.find-host output').textContent;
      };
      attachFind(transcript,document.querySelector('.find-host'),()=>{});
    `, loader: "jsx", sourcefile: "code-fold-harness.jsx", resolveDir: repo },
      bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file", ".svg": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="theme-dark platform-linux"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body style="margin:0"><div class="find-host"></div><div class="transcript" style="height:560px;overflow:auto;width:520px"><div class="msg-assistant"></div><div style="height:2000px"></div></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.CODE_FOLD_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:800,height:700,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}});
        const js=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
        try{
          await win.loadFile(path.join(process.env.CODE_FOLD_DIR,'index.html'));
          const result={};
          result.short=await js('show(codeFence(code("short",40)));return state();');
          result.finished=await js('show(codeFence(code("done",300)));return state();');
          result.copy=await js('document.querySelector(".code-copy").click();await wait(20);return window.copied===code("done",300);');
          result.numbered=await js('document.documentElement.classList.add("code-linenos");await wait(50);return state();');
          result.wrapped=await js('show(codeFence(code("wide",60,120)),{key:"wide"});document.documentElement.classList.add("code-wrap");await wait(50);return state();');
          await js('document.documentElement.classList.remove("code-wrap","code-linenos");');
          result.opened=await js('show(codeFence(code("done",300)),{key:"b"});document.querySelector(".code-fold").click();await wait(20);return state();');
          // More of the answer arrives after the block the reader opened.
          result.stillOpen=await js('const text=codeFence(code("done",300));show(text+nl+nl+"More",{key:"b",live:true,incremental:true});show(text+nl+nl+"More words",{key:"b",live:true,incremental:true});show(text+nl+nl+"More words.",{key:"b",incremental:true});await wait(20);return state();');
          result.less=await js('const block=document.querySelector(".code-block");transcript.scrollTop=4000;document.querySelector(".code-fold").click();await wait(50);const view=transcript.getBoundingClientRect(),box=block.getBoundingClientRect();return {...state(),inView:box.top>=view.top-1&&box.top<view.bottom};');
          await js('transcript.scrollTop=0;');
          // Written in view: the block grows, closes and the answer ends without folding.
          result.writing=await js('const text=codeFence(code("live",300)).slice(0,-4);show("Here:"+nl+nl+text.slice(0,1200),{key:"c",live:true,incremental:true});const early=state();show("Here:"+nl+nl+text,{key:"c",live:true,incremental:true});return {early,late:state()};');
          result.closed=await js('const text="Here:"+nl+nl+codeFence(code("live",300));show(text+nl+nl+"Done",{key:"c",live:true,incremental:true});const during=state();show(text+nl+nl+"Done.",{key:"c",incremental:true});await wait(20);return {during,after:state()};');
          // Without the timeline a chunk remounts the block; it waits for the answer, and the end does not fold it.
          result.classic=await js('const text=codeFence(code("classic",300));show(text.slice(0,2400),{key:"d",live:true});const live=state();show(text+nl+nl+"End",{key:"d"});await wait(20);return {live,after:state()};');
          // Shown again later (another chat, back again): still open, while a new block folds.
          result.again=await js('show(codeFence(code("classic",300)),{key:"e"});const again=state();show(codeFence(code("fresh",300)),{key:"f"});return {again,fresh:state()};');
          result.find=await js('const count=findText("fresh 280");await wait(200);const box=document.querySelector(".code-line:nth-child(280)").getBoundingClientRect(),view=transcript.getBoundingClientRect();return {count,...state(),visible:box.top>=view.top&&box.bottom<=view.bottom};');
          process.stdout.write('CODE_FOLD:'+JSON.stringify(result)+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1);}
      });
    `);
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo,
        env: { ...process.env, CODE_FOLD_PROFILE: join(dir, "profile"), CODE_FOLD_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Code fold UI timed out: ${error}`)); }, 20000);
      child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", reason => { clearTimeout(timeout); reject(reason); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Code fold UI exited ${code ?? signal}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("CODE_FOLD:"))!.slice(10));
    const folded = { folded: true, button: "Show all 300 lines", expanded: "false", controls: true, cut: { line25: true, line26: true, line27: true }, clipped: true };
    const open = { folded: false, button: "Show less", expanded: "true", controls: true, clipped: false };
    expect(result.short).toMatchObject({ folded: false, button: null, clipped: false });
    expect(result.finished).toMatchObject(folded);
    expect(result.copy).toBe(true);
    expect(result.numbered).toMatchObject(folded);
    // Wrapped lines take several rows; the fold still ends after the 25th line.
    expect(result.wrapped).toMatchObject({ ...folded, button: "Show all 60 lines" });
    expect(result.opened).toMatchObject(open);
    expect(result.stillOpen).toMatchObject(open);
    expect(result.less).toMatchObject({ ...folded, inView: true });
    const unseen = { folded: false, button: "Show less", expanded: null, clipped: false };
    expect(result.writing.early).toMatchObject(unseen);
    expect(result.writing.late).toMatchObject(unseen);
    expect(result.closed.during).toMatchObject(open);
    expect(result.closed.after).toMatchObject(open);
    // The text below the block keeps its place as the block closes and the answer ends.
    expect(result.closed.during.top).toBe(result.writing.late.top);
    expect(result.closed.during.below).toBe(result.writing.late.below);
    expect(result.closed.after.below).toBe(result.closed.during.below);
    expect(result.classic.live).toMatchObject(unseen);
    expect(result.classic.after).toMatchObject(open);
    expect(result.again.again).toMatchObject(open);
    expect(result.again.fresh).toMatchObject(folded);
    expect(result.find).toMatchObject({ count: "1 of 1", ...open, visible: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30000);
