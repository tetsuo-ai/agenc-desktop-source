import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it("renders a clickable Run block with live and final inline output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-run-block-"));
  try {
    await build({ stdin: { contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
      import './src/renderer/styles.css';import {Markdown} from './src/renderer/src/components/Markdown.tsx';
      import {TerminalPane} from './src/renderer/src/components/TerminalPane.tsx';
      const root=createRoot(document.getElementById('root'));const terminalRoot=createRoot(document.getElementById('terminal-root'));
      let reads=0;let runs=0;const opened=new Set();
      window.lastCommand=null;
      window.deferRuns=false;window.resolveRunBlock=null;window.runCount=()=>runs;
      window.agenc={platform:'linux',terminalRunBlock:(_id,command)=>{window.lastCommand=command;const operationId=String(++runs);
        opened.forEach(fn=>fn({id:'tab',windowId:1,ownerSessionId:'session',cwd:'/tmp',state:'running',cursor:0,title:'Run: '+command.slice(0,40)}));
        setTimeout(()=>{document.getElementById('terminal-root').style.display='flex'},100);
        return window.deferRuns?new Promise(resolve=>{window.resolveRunBlock=()=>resolve({terminalId:'tab',operationId});}):Promise.resolve({terminalId:'tab',operationId});},
        terminalReadBlock:async()=>++reads<2?{text:'\\x1b[32mlive\\x1b[0m\\n',state:'running'}:
          {text:'\\x1b[32mlive\\x1b[0m\\nfinal\\n',state:'exited',commandExitCode:1},terminalShow:async()=>{window.shown=true},
        terminalList:async()=>[{id:'existing',windowId:1,ownerSessionId:'session',cwd:'/tmp',state:'idle',cursor:0}],
        onTerminalOpened:fn=>{opened.add(fn);return()=>opened.delete(fn)},onTerminalClosed:()=>()=>{},
        onTerminalData:()=>()=>{},onTerminalExit:()=>()=>{},onTerminalAgent:()=>()=>{},
        terminalAttach:async({id})=>({id,text:'',cursor:0,state:'running'}),
        terminalWrite:async()=>{},terminalResize:async()=>{},terminalFocus:async(id)=>{window.focusedTerminal=id},
        terminalKill:async()=>{},terminalStart:async()=>({ok:true})};
      window.hideBlock=()=>flushSync(()=>root.render(null));
      window.renderBlock=(command='echo hello',live=false,enabled=true,session='session')=>flushSync(()=>root.render(React.createElement(Markdown,{
        text:'\\x60\\x60\\x60bash\\n'+command+'\\n\\x60\\x60\\x60',live,
        ...(enabled?{runSessionId:session,runMessageId:'message',runPlatform:'linux',terminalAvailable:true}:{})})));
      flushSync(()=>terminalRoot.render(React.createElement(TerminalPane,{cwd:'/tmp',wide:false,onToggleWide:()=>{},onClose:()=>{}})));
      window.renderBlock('echo first',true);
    `, loader: "jsx", sourcefile: "run-block-harness.jsx", resolveDir: repo },
      bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="theme-dark platform-linux"><body><div id="root" style="width:400px"></div><div id="terminal-root" style="width:400px;height:240px;display:none"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.RUN_BLOCK_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:800,height:600,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
        const js=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
        try{
          await win.loadFile(path.join(process.env.RUN_BLOCK_DIR,'index.html'));
          const streaming=await js('return !!document.querySelector(".code-run");');
          const stale=await js('window.renderBlock("echo first");const old=document.querySelector(".code-run");window.renderBlock("echo hello");old.click();return window.lastCommand;');
          const layout=await js('window.renderBlock("echo "+"x".repeat(500));const block=document.querySelector(".code-block"),header=block.querySelector(".code-header"),pre=block.querySelector("pre");const result={header:header?.contains(block.querySelector(".code-run"))&&header?.contains(block.querySelector(".code-copy")),separate:header?.getBoundingClientRect().bottom<=pre.getBoundingClientRect().top+1,scrolls:pre.scrollWidth>pre.clientWidth&&pre.getBoundingClientRect().right<=block.getBoundingClientRect().right+1,copyVisible:getComputedStyle(block.querySelector(".code-copy")).opacity==="1"};window.renderBlock("echo hello");return result;');
          const before=await js('return !!document.querySelector(".code-run");');
          await js('document.querySelector(".code-run").click();');
          await new Promise(resolve=>setTimeout(resolve,650));
          const after=await js('return {text:document.querySelector(".code-run-output")?.textContent};');
          const focus=await js('return {tab:document.querySelector(".terminal-tab.active .terminal-tab-title")?.textContent,focused:document.activeElement?.closest(".terminal-screen")?.classList.contains("hidden")===false,foreground:window.focusedTerminal};');
          await js('document.querySelector(".code-run-output button").click();');
          const shown=await js('return window.shown===true;');
          const command=await js('return window.lastCommand;');
          await js('window.renderBlock("echo hello",false,false);');
          const inert=await js('return !!document.querySelector(".code-run");');
          const pending=await js('window.deferRuns=true;window.hideBlock();window.renderBlock("echo hello");const count=window.runCount();const button=document.querySelector(".code-run");button.click();button.click();const started=window.runCount()-count;await new Promise(resolve=>setTimeout(resolve,50));const disabled=document.querySelector(".code-run").disabled;window.hideBlock();window.renderBlock("other",false,true,"other-session");window.hideBlock();window.renderBlock("echo hello");const waiting=document.querySelector(".code-run-output")?.textContent;window.resolveRunBlock();return {started,disabled,waiting};');
          await new Promise(resolve=>setTimeout(resolve,650));
          const remounted=await js('return document.querySelector(".code-run-output")?.textContent;');
          process.stdout.write('RUN_BLOCK:'+JSON.stringify({streaming,stale,layout,before,after,focus,shown,inert,command,pending,remounted})+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1);}
      });
    `);
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo,
        env: { ...process.env, RUN_BLOCK_PROFILE: join(dir, "profile"), RUN_BLOCK_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Run block UI timed out: ${error}`)); }, 15000);
      child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", reason => { clearTimeout(timeout); reject(reason); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Run block UI exited ${code ?? signal}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("RUN_BLOCK:"))!.slice(10));
    expect(result.streaming).toBe(false);
    expect(result.stale).toBeNull();
    expect(result.layout).toEqual({ header: true, separate: true, scrolls: true, copyVisible: true });
    expect(result.before).toBe(true);
    expect(result.command).toBe("echo hello");
    expect(result.after.text).toContain("Exit code 1");
    expect(result.after.text).toContain("live\nfinal");
    expect(result.after.text).not.toContain("\u001b");
    expect(result.focus).toEqual({ tab: "Run: echo hello", focused: true, foreground: "tab" });
    expect(result.shown).toBe(true);
    expect(result.inert).toBe(false);
    expect(result.pending.started).toBe(1);
    expect(result.pending.disabled).toBe(true);
    expect(result.pending.waiting).toContain("Running");
    expect(result.remounted).toContain("Exit code 1");
    expect(result.remounted).toContain("live\nfinal");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20000);
