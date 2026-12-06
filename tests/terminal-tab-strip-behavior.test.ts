import { spawn, spawnSync, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
const electronAvailable = spawnSync(electronPath, ["--version"], { stdio: "ignore" }).status === 0;
const source = (path: string): string => process.env.TERMINAL_TAB_TEST_BASELINE === "1"
  ? execFileSync("git", ["show", `HEAD:${path}`], { cwd: repo, encoding: "utf8" })
  : readFileSync(join(repo, path), "utf8");

it("keeps the add button outside a scrollable tab list and reveals the active tab", () => {
  const pane = source("src/renderer/src/components/TerminalPane.tsx");
  const styles = source("src/renderer/styles.css");
  expect(pane).toMatch(/<div className="terminal-tab-strip"[^>]*>[\s\S]*?<\/div>\s*<button\s+className="browser-btn tab-add"/);
  expect(pane).toContain('selected?.scrollIntoView({ block: "nearest", inline: "nearest" })');
  expect(pane).toMatch(/className="terminal-tab-title" title=\{/);
  expect(styles).toMatch(/\.terminal-tab-strip\s*\{[^}]*overflow-x:\s*auto/);
  expect(styles).toMatch(/\.terminal-tab-title\s*\{[^}]*max-width:[^;]+;[^}]*text-overflow:\s*ellipsis/);
});

it.skipIf(!electronAvailable)("keeps a long active Run tab and pinned New terminal control reachable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-terminal-tabs-"));
  try {
    await build({ stdin: { contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import './src/renderer/styles.css';import {TerminalPane} from './src/renderer/src/components/TerminalPane.tsx';
      const opened=new Set(),closed=new Set();let serial=0;
      const info=(id,title)=>({id,title,windowId:1,ownerSessionId:'session',cwd:'/tmp',state:'idle',cursor:0});
      window.longTitle='Run: '+('very long command '.repeat(12));window.killed=[];
      window.agenc={terminalList:async()=>[info('existing')],
        onTerminalOpened:fn=>{opened.add(fn);return()=>opened.delete(fn)},
        onTerminalClosed:fn=>{closed.add(fn);return()=>closed.delete(fn)},
        onTerminalData:()=>()=>{},onTerminalExit:()=>()=>{},onTerminalAgent:()=>()=>{},
        terminalAttach:async({id})=>({id,text:'',cursor:0,state:'idle'}),
        terminalWrite:async()=>{},terminalResize:async()=>{},terminalFocus:async()=>{},
        terminalKill:async(id)=>{window.killed.push(id);closed.forEach(fn=>fn({id}))},
        terminalStart:async({id})=>{window.created=id;return {ok:true}}};
      createRoot(document.getElementById('root')).render(React.createElement(TerminalPane,
        {cwd:'/tmp',wide:false,onToggleWide:()=>{},onClose:()=>{}}));
      window.openLong=()=>opened.forEach(fn=>fn(info('long',window.longTitle)));
    `, loader: "jsx", sourcefile: "terminal-tabs-harness.jsx", resolveDir: repo },
      bundle: true, outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file" } });
    // The real stylesheet: the strip's overflow and the title's ellipsis are CSS.
    await writeFile(join(dir, "styles.css"), await readFile(join(repo, "src", "renderer", "styles.css"), "utf8"));
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="theme-dark platform-linux"><head><link rel="stylesheet" href="styles.css"></head><body style="margin:0"><div id="root" style="width:260px;height:260px;display:flex"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.TAB_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:500,height:400,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
        const js=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
        try{
          await win.loadFile(path.join(process.env.TAB_DIR,'index.html'));
          await new Promise(resolve=>setTimeout(resolve,150));
          await js('window.openLong()');
          await new Promise(resolve=>setTimeout(resolve,80));
          const before=await js('const strip=document.querySelector(".terminal-tab-strip"),title=document.querySelector(".terminal-tab.active .terminal-tab-title"),close=document.querySelector(".terminal-tab.active .browser-tab-x"),add=document.querySelector(".terminal-bar .tab-add"),bar=document.querySelector(".terminal-bar");const r=element=>element.getBoundingClientRect();return {scrollable:getComputedStyle(strip).overflowX==="auto"&&strip.scrollWidth>strip.clientWidth,truncated:title.scrollWidth>title.clientWidth&&getComputedStyle(title).textOverflow==="ellipsis",fullTitle:title.title===window.longTitle,closeVisible:r(close).left>=r(strip).left-1&&r(close).right<=r(strip).right+1,addVisible:r(add).left>=r(bar).left&&r(add).right<=r(bar).right+1,addPinned:!strip.contains(add)};');
          await js('document.querySelector(".terminal-tab.active .browser-tab-x").click()');
          await new Promise(resolve=>setTimeout(resolve,30));
          const closeWorked=await js('return window.killed.includes("long")');
          await js('document.querySelector(".terminal-bar .tab-add").click()');
          await new Promise(resolve=>setTimeout(resolve,30));
          const addWorked=await js('return !!window.created');
          process.stdout.write('TABS:'+JSON.stringify({before,closeWorked,addWorked})+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1)}
      });
    `);
    const stdout = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, [join(dir, "main.cjs")], { cwd: repo,
        env: { ...process.env, TAB_PROFILE: join(dir, "profile"), TAB_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "", error = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Terminal tab UI timed out: ${error}`)); }, 15_000);
      child.stdout.on("data", chunk => { output += String(chunk); }); child.stderr.on("data", chunk => { error += String(chunk); });
      child.on("error", reason => { clearTimeout(timeout); reject(reason); });
      child.on("close", (code, signal) => { clearTimeout(timeout); code === 0 ? resolveOutput(output) : reject(new Error(`Terminal tab UI exited ${code ?? signal}: ${error}`)); });
    });
    const result = JSON.parse(stdout.split("\n").find(line => line.startsWith("TABS:"))!.slice(5));
    expect(result).toEqual({ before: { scrollable: true, truncated: true, fullTitle: true,
      closeVisible: true, addVisible: true, addPinned: true }, closeWorked: true, addWorked: true });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20_000);
