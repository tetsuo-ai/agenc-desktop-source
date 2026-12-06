import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("shows plugin slash hints and inserts the selected command at 360 and 760 px", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-plugin-command-menu-"));
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import './src/renderer/styles.css';
        settingsCache.plugins={schemaVersion:1,capabilities:{catalog:true,marketplaceInstall:true,structuredMcp:true},
          plugins:[{id:'stonks-copilot',name:'stonks-copilot',displayName:'Stonks Copilot',
            description:'Stocks',source:'team',category:'finance',capabilities:[],components:{apps:0,skills:0,mcpServers:0},
            installed:true,enabled:true,updateAvailable:false,verificationState:'unsigned-local',
            commands:[{name:'stonks-copilot:stock',argumentHint:'<ticker>',description:'Look up a stock'}]},
            {id:'market-tools',name:'market-tools',displayName:'Market Tools',
            description:'Markets',source:'team',category:'finance',capabilities:[],components:{apps:0,skills:0,mcpServers:0},
            installed:true,enabled:true,updateAvailable:false,verificationState:'unsigned-local',
            commands:[{name:'market-tools:screen',argumentHint:'<'+'screen-criteria-'.repeat(6)+'x>',description:'Screen stocks'}]}],
          catalog:[],marketplaces:[],mcpServers:[],apps:[],skills:[],errors:[]};
        window.agenc=new Proxy({}, {get:(_,key)=>()=>key==='pluginStatus'?Promise.resolve(settingsCache.plugins):Promise.resolve(undefined)});
        window.submissions=[];
        createRoot(document.getElementById('root')).render(<div className="app"><main className="main">
          <Composer running={false} disabled={false} onSend={(content)=>{window.submissions.push(content);return true;}} onStop={()=>{}} />
        </main></div>);
        window.fixture={setText(text){const field=document.querySelector('.composer textarea');field.focus();
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,text);
          field.setSelectionRange(text.length,text.length);
          field.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}));
        },
          snapshot(){const menu=document.querySelector('.composer-mention-menu');
            const field=document.querySelector('.composer textarea');
            const rect=menu?.getBoundingClientRect();
            return {menu:!!menu,options:[...(menu?.querySelectorAll('[role="option"]')||[])].map(node=>({
              text:node.textContent,hint:node.querySelector('.composer-mention-menu-hint')?.textContent,
              slugWidth:node.querySelector('.composer-mention-menu-slug')?.getBoundingClientRect().width??0,
              overflows:node.scrollWidth>node.clientWidth+1,
              selected:node.getAttribute('aria-selected')})),
              rect:rect&&{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom},
              viewport:innerWidth,value:field.value,start:field.selectionStart,end:field.selectionEnd,
              hint:document.querySelector('.composer-mention-ghost')?.textContent,
              submissions:[...window.submissions]};}};
      `,
      resolveDir: repo, sourcefile: "command-menu-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: join(directory, "renderer.js"),
      logLevel: "silent", plugins: [{ name: "worklet", setup(build) {
        build.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        build.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }], loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl",
        ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), `<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.app,.main{height:100%;min-width:0}.main{display:flex;flex-direction:column;justify-content:flex-end;padding:20px;box-sizing:border-box}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>`);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.COMMAND_MENU_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        let win;
        try {
          win=new BrowserWindow({width:760,height:560,show:false,webPreferences:{offscreen:true,backgroundThrottling:false}});
          await win.loadFile(process.env.COMMAND_MENU_HTML);
          const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
          const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
          const key=keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});};
          const result=[];
          for(const width of [360,760]){
            win.setSize(width,560);await wait(50);
            await js('window.fixture.setText("/stonks");');await wait(80);
            const open=await js('return window.fixture.snapshot();');
            win.webContents.focus();
            // The "/" menu also lists plugins and skills; move to the command itself.
            const target=open.options.findIndex(option=>option.text.includes('/stonks-copilot:stock'));
            const selected=Math.max(0,open.options.findIndex(option=>option.selected==='true'));
            key('Down');key('Up');
            for(let step=0;step<(target-selected+open.options.length)%open.options.length;step++)key('Down');
            key('Enter');await wait(80);
            const chosen=await js('return window.fixture.snapshot();');
            await js('window.fixture.setText(window.fixture.snapshot().value+"AAPL");');await wait(80);
            key('Enter');await wait(80);
            const submitted=await js('return window.fixture.snapshot();');
            await js('window.fixture.setText("/market");');await wait(80);
            const longHint=await js('return window.fixture.snapshot();');
            await js('window.fixture.setText("");');await wait(50);
            result.push({width,open,chosen,submitted,longHint});
          }
          process.stdout.write(JSON.stringify(result));
        } catch(error){process.stderr.write(String(error.stack||error));process.exitCode=1;}
        finally{win?.destroy();app.quit();}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { env: {
        ...process.env, COMMAND_MENU_PROFILE: join(directory, "profile"),
        COMMAND_MENU_HTML: join(directory, "index.html"),
      } });
      let stdout = "", stderr = "";
      child.stdout.on("data", (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
      child.on("error", reject);
      child.on("exit", (code, signal) => code === 0 ? resolveOutput(stdout) : reject(new Error(stderr || `Electron exited ${code ?? signal}`)));
    });
    const rows = JSON.parse(output) as Array<{
      width: number;
      open: { menu: boolean; options: Array<{ text: string; hint?: string; slugWidth: number; overflows: boolean }>; rect: { left: number; right: number; top: number }; viewport: number };
      chosen: { value: string; start: number; end: number; hint?: string; submissions: string[] };
      submitted: { submissions: string[] };
      longHint: { options: Array<{ text: string; hint?: string; slugWidth: number; overflows: boolean }> };
    }>;
    for (const [index, row] of rows.entries()) {
      expect(row.open.menu).toBe(true);
      expect(row.open.options.some((option) => option.text.includes("/stonks-copilot:stock") && option.hint === "<ticker>")).toBe(true);
      // A long plugin hint shrinks with an ellipsis; the command name stays visible.
      expect(row.longHint.options.some((option) => (option.hint ?? "").length > 90)).toBe(true);
      for (const option of [...row.open.options, ...row.longHint.options]) {
        expect(option.slugWidth).toBeGreaterThan(40);
        expect(option.overflows).toBe(false);
      }
      expect(row.open.rect.left).toBeGreaterThanOrEqual(0);
      expect(row.open.rect.right).toBeLessThanOrEqual(row.open.viewport);
      expect(row.open.rect.top).toBeGreaterThanOrEqual(0);
      expect(row.chosen.value).toBe("/stonks-copilot:stock ");
      expect(row.chosen.start).toBe(row.chosen.value.length);
      expect(row.chosen.end).toBe(row.chosen.start);
      expect(row.chosen.hint).toBe("<ticker>");
      expect(row.chosen.submissions).toHaveLength(index);
      expect(row.submitted.submissions).toHaveLength(index + 1);
      expect(row.submitted.submissions[index]).toBe("/stonks-copilot:stock AAPL");
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
