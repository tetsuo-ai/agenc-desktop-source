import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

/**
 * Mounted keyboard check for terminal find: the real TerminalPane and
 * xterm, driven by real key events, with a spy on the actual IPC surface
 * (window.agenc). A full find session — Ctrl/Cmd+F, typing, Enter,
 * Shift+Enter, Escape, and a pane resize that reflows the buffer — must
 * send no PTY input and start or kill no terminal. Typing after Escape
 * must reach the PTY again, which proves the spy is wired to a live
 * terminal rather than merely never called.
 */
const repo = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
// The test window loads only the local bundle built below.
const electronEnv = { ...process.env, ELECTRON_DISABLE_SANDBOX: "1" };
const electronAvailable =
  spawnSync(electronPath, ["--version"], { stdio: "ignore", env: electronEnv }).status === 0;

it.skipIf(!electronAvailable)(
  "finds by keyboard in the mounted pane without touching the PTY or lifecycle",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "agenc-terminal-find-"));
    try {
      await build({
        stdin: {
          contents: `
      import React from 'react';import {createRoot} from 'react-dom/client';
      import './src/renderer/styles.css';import '@xterm/xterm/css/xterm.css';
      import {TerminalPane} from './src/renderer/src/components/TerminalPane.tsx';
      const opened=new Set(),closed=new Set();
      const info=(id,title)=>({id,title,windowId:1,ownerSessionId:'session',cwd:'/tmp',state:'idle',cursor:0});
      const scrollback=[
        '\\u754c error first',
        'error second',
        'building '+'module-'.repeat(8)+'error-inside.ts done',
        'error third',
        '$ ready',
      ].join('\\r\\n');
      window.__calls={write:[],start:[],kill:[],resize:[],focus:[],attach:[]};
      window.agenc={platform:'linux',
        terminalList:async()=>[info('term-1')],
        onTerminalOpened:fn=>{opened.add(fn);return()=>opened.delete(fn)},
        onTerminalClosed:fn=>{closed.add(fn);return()=>closed.delete(fn)},
        onTerminalData:()=>()=>{},onTerminalExit:()=>()=>{},onTerminalAgent:()=>()=>{},
        terminalAttach:async({id})=>{window.__calls.attach.push(id);
          return {id,text:scrollback,cursor:scrollback.length,state:'idle'};},
        terminalWrite:async(id,data)=>{window.__calls.write.push(data);},
        terminalResize:async(id,cols,rows)=>{window.__calls.resize.push([cols,rows]);},
        terminalFocus:async(id)=>{window.__calls.focus.push(id);},
        terminalKill:async(id)=>{window.__calls.kill.push(id);},
        terminalStart:async({id})=>{window.__calls.start.push(id);return {ok:true};}};
      createRoot(document.getElementById('root')).render(React.createElement(TerminalPane,
        {cwd:'/tmp',wide:false,onToggleWide:()=>{},onClose:()=>{}}));
      window.__setPlatform=platform=>{window.agenc.platform=platform;};
      window.__resizeRoot=width=>{document.getElementById('root').style.width=width+'px';};
      window.__state=()=>{
        const input=document.querySelector('.terminal-find input');
        const output=document.querySelector('.terminal-find output');
        const active=document.activeElement;
        const selection=[...document.querySelectorAll('.xterm-selection div')]
          .map(div=>{const r=div.getBoundingClientRect();
            return {left:r.left,top:r.top,width:r.width,height:r.height};})
          .filter(rect=>rect.height>0&&rect.width>0);
        // The text under the selection's first row, read back by cells:
        // the row whose top aligns with the selection, the column from
        // its left edge, wide glyphs counting two cells.
        let selected=null;
        if(selection.length>0){
          const sel=selection[0];
          const cellWidth=sel.width/5;
          const rows=[...document.querySelectorAll('.xterm-rows > div')];
          const row=rows.find(div=>Math.abs(div.getBoundingClientRect().top-sel.top)<2);
          if(row){
            const rowRect=row.getBoundingClientRect();
            const column=Math.round((sel.left-rowRect.left)/cellWidth);
            const cells=[];
            for(const {segment} of new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(row.textContent)){
              const wide=[...segment].some(char=>char.codePointAt(0)>=0x2e80);
              cells.push(segment);if(wide)cells.push('');
            }
            selected={column,text:cells.slice(column,column+5).join('')};
          }
        }
        return {
          findOpen:input!==null,
          label:output?output.textContent:null,
          inputValue:input?input.value:null,
          activeInFind:active!==null&&active.closest('.terminal-find')!==null,
          activeInTerminal:active!==null&&active.classList.contains('xterm-helper-textarea'),
          selection,
          selected,
          calls:JSON.parse(JSON.stringify(window.__calls)),
        };
      };
    `,
          loader: "jsx",
          sourcefile: "terminal-find-harness.jsx",
          resolveDir: repo,
        },
        bundle: true,
        outfile: join(dir, "renderer.js"),
        format: "iife",
        platform: "browser",
        logLevel: "silent",
        loader: { ".woff2": "file", ".ttf": "file", ".png": "file" },
      });
      await writeFile(
        join(dir, "styles.css"),
        await readFile(join(repo, "src", "renderer", "styles.css"), "utf8"),
      );
      await writeFile(
        join(dir, "index.html"),
        '<!doctype html><html class="theme-dark platform-linux"><head><link rel="stylesheet" href="styles.css">' +
          '<link rel="stylesheet" href="renderer.css"></head>' +
          '<body style="margin:0"><div id="root" style="width:680px;height:360px;display:flex"></div>' +
          '<script src="renderer.js"></script></body></html>',
      );
      await writeFile(
        join(dir, "main.cjs"),
        String.raw`
      const {app,BrowserWindow}=require('electron');const path=require('node:path');
      app.setPath('userData',process.env.FIND_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:460,show:false,
          webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
        const js=code=>win.webContents.executeJavaScript('(async()=>{'+code+'})()');
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const key=(keyCode,modifiers=[])=>{
          win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});
          win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});
        };
        const type=async(text)=>{for(const char of text){
          win.webContents.sendInputEvent({type:'char',keyCode:char});await wait(40);}};
        try{
          await win.loadFile(path.join(process.env.FIND_DIR,'index.html'));
          await wait(600);
          const out={};
          out.mounted=await js('return window.__state()');
          // Ctrl+F opens find and focuses its input.
          key('f',['control']);await wait(250);
          out.opened=await js('return window.__state()');
          // Typing searches: first hit is after the wide glyph, cell 3.
          await type('error');await wait(250);
          out.typed=await js('return window.__state()');
          // Enter walks forward, Shift+Enter back, and both wrap.
          key('Return');await wait(200);
          out.next=await js('return window.__state()');
          key('Return',['shift']);await wait(200);
          out.previous=await js('return window.__state()');
          key('Return');await wait(150);key('Return');await wait(200);
          out.wrappedLine=await js('return window.__state()');
          // Narrowing the pane reflows the buffer; the open find must
          // refresh onto the match's new coordinates, not stale ones.
          await js('window.__resizeRoot(360)');await wait(700);
          out.reflowed=await js('return window.__state()');
          key('Return');await wait(150);key('Return');await wait(200);
          out.wrappedAround=await js('return window.__state()');
          // Escape closes find and returns focus to the terminal.
          key('Escape');await wait(250);
          out.closed=await js('return window.__state()');
          // Cmd+F is the macOS shortcut.
          await js("window.__setPlatform('darwin')");
          key('f',['meta']);await wait(250);
          out.openedMac=await js('return window.__state()');
          key('Escape');await wait(250);
          await js("window.__setPlatform('linux')");
          out.closedMac=await js('return window.__state()');
          // The terminal is live again: ordinary typing reaches the PTY,
          // proving the write spy was wired all along.
          await type('x');await wait(250);
          out.afterClose=await js('return window.__state()');
          process.stdout.write('FIND:'+JSON.stringify(out)+'\n');app.quit();
        }catch(error){console.error(error);app.exit(1)}
      });
    `,
      );
      const stdout = await new Promise<string>((resolveOutput, reject) => {
        const child = spawn(electronPath, [join(dir, "main.cjs")], {
          cwd: repo,
          env: { ...electronEnv, FIND_PROFILE: join(dir, "profile"), FIND_DIR: dir },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let output = "";
        let error = "";
        const timeout = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error(`Terminal find UI timed out: ${error}`));
        }, 25_000);
        child.stdout.on("data", (chunk) => {
          output += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
          error += String(chunk);
        });
        child.on("error", (reason) => {
          clearTimeout(timeout);
          reject(reason);
        });
        child.on("close", (code, signal) => {
          clearTimeout(timeout);
          code === 0
            ? resolveOutput(output)
            : reject(new Error(`Terminal find UI exited ${code ?? signal}: ${error}`));
        });
      });
      const line = stdout.split("\n").find((entry) => entry.startsWith("FIND:"));
      expect(line, stdout).toBeDefined();
      const out = JSON.parse(line!.slice(5));

      // Mounted with the existing terminal: attached, focused, no lifecycle.
      expect(out.mounted.findOpen).toBe(false);
      expect(out.mounted.activeInTerminal).toBe(true);
      expect(out.mounted.calls.attach).toEqual(["term-1"]);
      expect(out.mounted.calls.start).toEqual([]);
      expect(out.mounted.calls.kill).toEqual([]);

      // Ctrl+F opened find into its input; typing found all four hits and
      // selected the first at its real cell column, past the wide glyph.
      expect(out.opened.findOpen).toBe(true);
      expect(out.opened.activeInFind).toBe(true);
      expect(out.typed.inputValue).toBe("error");
      expect(out.typed.label).toBe("1 of 4");
      expect(out.typed.selected, JSON.stringify(out.typed)).toEqual({ column: 3, text: "error" });

      // Enter / Shift+Enter walk both ways.
      expect(out.next.label).toBe("2 of 4");
      expect(out.next.selected.text).toBe("error");
      expect(out.previous.label).toBe("1 of 4");
      expect(out.wrappedLine.label).toBe("3 of 4");
      expect(out.wrappedLine.selected.text).toBe("error");

      // Reflow moved the match; the refreshed selection still covers it.
      expect(out.reflowed.label).toBe("3 of 4");
      expect(out.reflowed.selected.text).toBe("error");
      expect(
        out.reflowed.selection[0].top !== out.wrappedLine.selection[0].top ||
          out.reflowed.selection[0].left !== out.wrappedLine.selection[0].left,
      ).toBe(true);
      expect(out.reflowed.calls.resize.length).toBeGreaterThan(
        out.wrappedLine.calls.resize.length,
      );

      // Next wraps from the last hit back to the first.
      expect(out.wrappedAround.label).toBe("1 of 4");
      expect(out.wrappedAround.selected).toEqual({ column: 3, text: "error" });

      // Escape closed find, cleared the selection, restored terminal focus.
      expect(out.closed.findOpen).toBe(false);
      expect(out.closed.selection).toEqual([]);
      expect(out.closed.activeInTerminal).toBe(true);

      // Cmd+F opened it on the macOS platform setting; Escape closed it.
      expect(out.openedMac.findOpen).toBe(true);
      expect(out.openedMac.activeInFind).toBe(true);
      expect(out.closedMac.findOpen).toBe(false);
      expect(out.closedMac.activeInTerminal).toBe(true);

      // Through the whole session: no PTY input, no terminal started or
      // killed. Only after Escape does ordinary typing reach the PTY.
      for (const step of [
        out.opened,
        out.typed,
        out.next,
        out.previous,
        out.wrappedLine,
        out.reflowed,
        out.wrappedAround,
        out.closed,
        out.openedMac,
        out.closedMac,
      ]) {
        expect(step.calls.write).toEqual([]);
        expect(step.calls.start).toEqual([]);
        expect(step.calls.kill).toEqual([]);
      }
      expect(out.afterClose.calls.write).toEqual(["x"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  30_000,
);
