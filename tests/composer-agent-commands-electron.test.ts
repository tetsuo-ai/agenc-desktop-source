/**
 * The composer's "/" in an outside agent's chat (both switches): the agent's own commands as it listed them, asked
 * for the open chat only (the chat state carries only a mark that the list changed), here
 * Claude Code 2.1.328's list from its recorded init line and command rows (fixtures/claude-commands.jsonl, turned into
 * the list by the engine's own helpers), in the real Composer in Electron, in the chat look's light, dark and glass.
 * A Core chat's menu stays as it was. AGENC_COMPOSER_CAPTURES=<folder> keeps the screenshots.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
import { claudeCommandRows, claudeCommands } from "../src/main/outsideAgents/chat/claudeEngine.js";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("lists the chat's agent's own commands in the one menu, says nothing before it listed them, and leaves Core's menu as it was", async () => {
  const recorded = (await readFile(join(repo, "src/main/outsideAgents/chat/fixtures/claude-commands.jsonl"), "utf8"))
    .split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, unknown>);
  const init = recorded.find(line => line.type === "system" && line.subtype === "init")!;
  const rows = claudeCommandRows(recorded.findLast(line => line.subtype === "commands_changed")!.commands)!;
  const commands = claudeCommands(init.slash_commands as string[], new Set(init.terminal_slash_commands as string[]), rows);
  const directory = await mkdtemp(join(tmpdir(), "agenc-agent-commands-"));
  const captures = process.env.AGENC_COMPOSER_CAPTURES;
  if (captures) await mkdir(captures, { recursive: true });
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {ModifiedSend} from './src/renderer/src/sendShortcut.ts';
      import {Composer} from './src/renderer/src/components/Composer.tsx';
      import {settingsCache} from './src/renderer/src/settingsData.ts';
      import './src/renderer/styles.css';
      import './src/renderer/src/look/tokens.css';
      import './src/renderer/src/look/icons.css';
      import './src/renderer/src/look/prose.css';
      import './src/renderer/src/look/turn.css';
      import './src/renderer/src/look/composer.css';
      import './src/renderer/src/look/frame.css';
      import './src/renderer/src/look/lead.css';
      const COMMANDS=${JSON.stringify(commands)};
      const calls={send:[],asked:[]};
      settingsCache.plugins={plugins:[{id:'review-tools',name:'review-tools',displayName:'Review tools',
        installed:true,enabled:true,verificationState:'unsigned-local',
        commands:[{name:'review-tools:check',description:'Check the current change',argumentHint:'<scope>'}]}],skills:[]};
      let modified=false, commands=null, seq=undefined, outside=true;
      window.agenc=new Proxy({timeline:true,platform:'linux',pluginStatus:async()=>settingsCache.plugins,
        outsideChatCommands:async(id)=>{calls.asked.push(id);return commands;}},
        {get:(target,key)=>key in target?target[key]:()=>Promise.resolve(undefined)});
      const root=createRoot(document.getElementById('root'));
      const render=()=>flushSync(()=>root.render(<ModifiedSend.Provider value={modified}><div className="app"><main className="main"><Composer
        projectCwd="/fixture/project" projectSessionId="oa-fixture" running={false} allowQueue disabled={false}
        onSend={(content)=>{calls.send.push(content);return true;}} onStop={()=>{}}
        {...(outside?{outsideControls:{lead:null,trail:null,commandsSeq:seq}}:{})} /></main></div></ModifiedSend.Provider>));
      render();
      const input=()=>document.querySelector('.composer textarea');
      window.fixture={calls,
        shortcut(platform){modified=!!platform;window.agenc.platform=platform||'linux';render();},
        list(on){commands=on?COMMANDS:null;seq=on?(seq??0)+1:undefined;render();},
        core(){outside=false;render();},
        setText(text){const field=input();field.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,text);
          field.setSelectionRange(text.length,text.length);field.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}));},
        snapshot(){const menu=document.querySelector('.composer-mention-menu');
          const rows=[...(menu?.querySelectorAll('[role="option"]')||[])];
          const kind=menu?.querySelector('.composer-mention-menu-kind');
          return {value:input().value,menu:!!menu,expanded:input().getAttribute('aria-expanded'),
            heading:menu?.querySelector('.composer-catalog-heading')?.textContent??null,
            note:menu?.querySelector('[role="status"]')?.textContent??null,
            names:rows.map(n=>n.querySelector('.composer-catalog-label')?.textContent),
            details:rows.map(n=>n.querySelector('.composer-mention-menu-kind')?.textContent??null),
            selected:menu?.querySelector('[aria-selected="true"] .composer-catalog-label')?.textContent,
            ghost:document.querySelector('.composer-mention-ghost')?.textContent??null,
            highlighted:[...document.querySelectorAll('.composer-highlight .composer-mention')].map(n=>n.textContent),
            rowHeight:rows[0]?Math.round(rows[0].getBoundingClientRect().height):0,
            kindStyle:kind?{color:getComputedStyle(kind).color,overflow:getComputedStyle(kind).textOverflow,wrap:getComputedStyle(kind).whiteSpace,
              width:Math.round(kind.getBoundingClientRect().width),row:Math.round(kind.parentElement.getBoundingClientRect().width)}:null,
            surface:menu&&getComputedStyle(menu).backgroundColor,
            box:menu&&(()=>{const b=menu.getBoundingClientRect();return {top:Math.round(b.top),bottom:Math.round(b.bottom),height:Math.round(b.height)};})()};}};
    `, resolveDir: repo, sourcefile: "agent-commands-fixture.jsx", loader: "jsx" },
      bundle: true, format: "iife", platform: "browser", outfile: join(directory, "page.js"), logLevel: "silent",
      plugins: [{ name: "fixture", setup(builder) {
        builder.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "worklet", namespace: "fixture" }));
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }], loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "page.html"), `<!doctype html><html class="platform-linux tl-look"><head><meta charset="utf-8"><link rel="stylesheet" href="page.css"><style>html,body,#root{height:100%;margin:0}*:not(.composer-catalog-label){animation:none!important;transition:none!important}.app,.main{height:100%;min-width:0}.main{display:flex;flex-direction:column;justify-content:flex-end;padding:20px;box-sizing:border-box;background:var(--look-page)}</style></head><body><div id="root"></div><script src="page.js"></script></body></html>`);
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.COMPOSER_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        let win;
        try {
          const fs=require('node:fs'),path=require('node:path');
          win=new BrowserWindow({width:760,height:620,show:false,webPreferences:{offscreen:true,backgroundThrottling:false}});
          const wait=ms=>new Promise(r=>setTimeout(r,ms));
          const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
          const key=keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});};
          const set=async text=>{await js('window.fixture.setText('+JSON.stringify(text)+');');await wait(150);};
          const snap=()=>js('return window.fixture.snapshot();');
          const shot=async name=>{if(!process.env.AGENC_COMPOSER_CAPTURES)return;const image=await win.webContents.capturePage();
            fs.writeFileSync(path.join(process.env.AGENC_COMPOSER_CAPTURES,name+'.png'),image.toPNG());};
          const results={};
          await win.loadFile(path.join(process.env.COMPOSER_DIR,'page.html'));await wait(250);
          win.webContents.focus();
          // Before the agent listed its commands: no menu, and a command still goes to the agent.
          await set('/');results.unknown=await snap();
          await set('/context');key('Enter');await wait(80);results.unknownSent=await js('return window.fixture.calls.send.slice();');
          await js('window.fixture.list(true);');await wait(80);
          for(const theme of ['light','dark','glass']){
            await js('document.documentElement.className="platform-linux tl-look'+(theme==='light'?'':' theme-dark')+(theme==='glass'?' theme-glass':'')+'";');
            await set('/');const bare=await snap();await shot('agent-commands-'+theme);
            await set('/co');const filtered=await snap();await shot('agent-commands-filtered-'+theme);
            results[theme]={bare,filtered};
          }
          await js('document.documentElement.className="platform-linux tl-look";');
          await set('/cont');key('Enter');await wait(80);results.picked=await snap();
          key('Enter');await wait(80);
          await set('/compact');key('Enter');await wait(80);results.whole=await snap();
          await set('/compact');key('Tab');await wait(80);results.tabbed=await snap();
          await set('/gre');key('Enter');await wait(80);results.hinted=await snap();
          await set('/greet Ada');results.typed=await snap();key('Enter');await wait(80);
          await set('/nothing-listed');results.none=await snap();key('Enter');await wait(80);
          await set('/');key('Down');key('Down');await wait(60);results.arrows=await snap();key('Escape');await wait(60);results.escaped=await snap();
          results.sent=await js('return window.fixture.calls.send.slice();');
          results.asked=await js('return window.fixture.calls.asked.slice();');
          results.completed=[];
          for(const platform of ['linux','darwin']){
            await js('window.fixture.shortcut('+JSON.stringify(platform)+');');
            await set('x');await set('/compact');key('Enter');await wait(80);
            results.completed.push(await snap());
          }
          await js('window.fixture.shortcut(null);');
          // A Core chat: Desktop's commands and Core's plugin commands, as before.
          await js('window.fixture.core();');await wait(80);
          await set('x');await set('/');results.core=await snap();
          await set('/zzz');results.coreNone=await snap();key('Enter');await wait(80);
          results.coreSent=await js('return window.fixture.calls.send.slice();');
          process.stdout.write(JSON.stringify(results));
        }catch(error){process.stderr.write(String(error.stack||error));process.exitCode=1;}
        finally{win?.destroy();app.quit();}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--no-sandbox", join(directory, "main.cjs")], { env: {
        ...process.env, ELECTRON_DISABLE_SANDBOX: "1", ELECTRON_OZONE_PLATFORM_HINT: "headless",
        COMPOSER_PROFILE: join(directory, "profile"), COMPOSER_DIR: directory,
      } });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill(); reject(new Error("Agent command menu check timed out")); }, 45_000);
      child.stdout.on("data", (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
      child.on("error", reject);
      child.on("exit", code => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(stderr)); });
    });
    const result = JSON.parse(output);
    // Not listed yet: no menu at all (no heading, no note), nothing asked, and Enter sends the command to the agent.
    expect(result.unknown).toMatchObject({ menu: false, expanded: "false" });
    expect(result.asked).toEqual(["oa-fixture"]);
    expect(result.unknownSent).toEqual(["/context"]);
    const names = commands.map(command => `/${command.name}`);
    for (const theme of ["light", "dark", "glass"]) {
      const { bare, filtered } = result[theme];
      // Every command the agent listed, in its order, each with its own description, and nothing of Desktop's or Core's.
      expect(bare.names).toEqual(names);
      expect(bare.details).toEqual(commands.map(command => command.description ?? null));
      expect(bare.heading).toBe("commands");
      expect(bare.note).toBeNull();
      expect(bare.names).not.toContain("/attach");
      expect(bare.names).not.toContain("/review-tools:check");
      expect(bare.expanded).toBe("true");
      // One line each: the description is cut at the row's end, in the look's quieter ink, on a solid menu.
      expect(bare.kindStyle).toMatchObject({ overflow: "ellipsis", wrap: "nowrap" });
      expect(bare.kindStyle.width).toBeLessThanOrEqual(bare.kindStyle.row);
      expect(bare.surface).not.toBe("rgba(0, 0, 0, 0)");
      expect(bare.box.top).toBeGreaterThanOrEqual(0);
      expect(bare.box.height).toBeLessThanOrEqual(300);
      // Typing narrows it: names that start with what is typed first, in the agent's own order.
      const starting = names.filter(name => name.slice(1).toLowerCase().startsWith("co"));
      expect(filtered.names.slice(0, starting.length)).toEqual(starting);
      expect(starting).toEqual(expect.arrayContaining(["/compact", "/context"]));
      expect(filtered.names.every((name: string) => name.toLowerCase().includes("co"))).toBe(true);
    }
    expect(result.light.bare.kindStyle.color).not.toBe(result.dark.bare.kindStyle.color);
    // Picking inserts the command; Enter then sends it as the message's text.
    expect(result.picked.value).toBe("/context ");
    expect(result.picked.highlighted).toEqual(["/context"]);
    // A command typed whole runs on Enter, as in the agent's own CLI; Tab only completes it.
    expect(result.whole).toMatchObject({ value: "", menu: false });
    expect(result.completed).toHaveLength(2);
    for (const completed of result.completed) expect(completed).toMatchObject({ value: "/compact ", menu: false });
    expect(result.tabbed).toMatchObject({ value: "/compact ", ghost: "<optional custom summarization instructions>" });
    // A command that takes input shows the agent's own hint once its name is in.
    expect(result.hinted).toMatchObject({ value: "/greet ", ghost: "<name>" });
    expect(result.typed.menu).toBe(false);
    // A command the agent did not list: no menu, no note, still sent.
    expect(result.none).toMatchObject({ menu: false, note: null });
    expect(result.arrows.selected).toBe(names[2]);
    expect(result.escaped.menu).toBe(false);
    expect(result.sent).toEqual(["/context", "/context", "/compact", "/greet Ada", "/nothing-listed"]);
    // Core's menu as it was: Desktop's own commands and Core's plugin commands, and its note when nothing matches.
    expect(result.core.names).toEqual(["/attach", "/review-tools:check"]);
    expect(result.coreNone).toMatchObject({ menu: true, note: "No matching commands." });
    expect(result.coreSent).toEqual(result.sent);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
