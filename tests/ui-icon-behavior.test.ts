import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it.each([1, 2])("paints exact monochrome masks and preserves native navigation at scale %i", async (deviceScale) => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-ui-icon-test-"));
  const rendererPath = join(directory, "renderer.js");
  const htmlPath = join(directory, "index.html");
  const mainPath = join(directory, "main.cjs");
  const profilePath = join(directory, "profile");
  try {
    await build({
      stdin: {
        contents: String.raw`
          import React from "react";import {createRoot} from "react-dom/client";import {flushSync} from "react-dom";
          import {UiIcon} from "./src/renderer/src/components/UiIcon.tsx";
          import {icons} from "./src/renderer/src/icons.ts";
          import * as Actions from "./src/renderer/src/components/ActionIcons.tsx";
          import {ChatNavigationControls} from "./src/renderer/src/components/ChatNavigationControls.tsx";
          const names=["archive","computer","chevron","document","share","clock","comment","settings","menu","help","wrench","zsh","link","aiSearch","image","voice","send"];
          window.backCalls=0;window.forwardCalls=0;
          flushSync(()=>createRoot(document.getElementById("root")).render(<main><h1>Design assets</h1><div className="icon-grid">{names.map(name=><div className="icon-cell" key={name}><UiIcon src={icons[name]} label={name==="settings"?"Preferences":undefined}/><span>{name}</span></div>)}</div><h2>Actions</h2><div className="icon-grid">{Object.entries(Actions).map(([name,Icon])=><div className="icon-cell" key={name}><Icon/><span>{name.replace("Icon","")}</span></div>)}<div className="icon-cell"><Actions.PinIcon filled/><span>Pinned</span></div></div><ChatNavigationControls canGoBack canGoForward={false} onGoBack={()=>window.backCalls++} onGoForward={()=>window.forwardCalls++}/><img className="brand-proof" src={icons.pluginFigma} alt="Original Figma brand"/><UiIcon src="https://untrusted.invalid/image.svg"/><UiIcon src={icons.pluginFigma}/></main>));
          window.iconSnapshot=()=>{
            const box=el=>{const b=el.getBoundingClientRect();return{x:b.x,y:b.y,width:b.width,height:b.height}};
            return {
              viewport:{width:innerWidth,height:innerHeight},
              masks:[...document.querySelectorAll('.ui-icon')].map(el=>({name:el.dataset.uiIcon,box:box(el),color:getComputedStyle(el).color,background:getComputedStyle(el).backgroundColor,mask:getComputedStyle(el).maskImage,maskSize:getComputedStyle(el).maskSize,filter:getComputedStyle(el).filter,shadow:getComputedStyle(el).boxShadow})),
              shapes:[...document.querySelectorAll('.ui-icon-svg')].map(svg=>({name:svg.dataset.uiIcon,box:box(svg),clipped:[...svg.querySelectorAll('path,circle,rect')].some(el=>{const b=el.getBBox(),v=svg.viewBox.baseVal;return b.x<v.x||b.y<v.y||b.x+b.width>v.x+v.width||b.y+b.height>v.y+v.height}),strokes:[...svg.querySelectorAll('[stroke="currentColor"]')].map(el=>({width:getComputedStyle(el).strokeWidth,cap:getComputedStyle(el).strokeLinecap,join:getComputedStyle(el).strokeLinejoin,vector:getComputedStyle(el).vectorEffect}))})),
              buttons:[...document.querySelectorAll('.chat-navigation-button')].map(el=>({...box(el),disabled:el.disabled})),
              brandFilter:getComputedStyle(document.querySelector('.brand-proof')).filter,
              panelBackground:getComputedStyle(document.querySelector('main')).backgroundColor,
              preferenceName:document.querySelector('.ui-icon[role="img"]')?.getAttribute('aria-label'),
              backCalls:window.backCalls,forwardCalls:window.forwardCalls,
            };
          };
        `,
        resolveDir: repoRoot, sourcefile: "ui-icon-harness.jsx", loader: "jsx",
      },
      bundle: true, format: "iife", platform: "browser", outfile: rendererPath,
      loader: { ".svg": "dataurl", ".png": "dataurl" }, logLevel: "silent",
    });
    await writeFile(htmlPath, `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"><style>body{padding:24px;background:var(--ui-surface-0,var(--bg))}main{color:var(--ui-text-muted,var(--text));background:var(--ui-surface-0,var(--bg))}h1,h2{font-size:14px;font-weight:500;margin:0 0 18px}h2{margin-top:24px}.icon-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:20px 6px}.icon-cell{display:flex;flex-direction:column;gap:9px;align-items:center}.icon-cell>span:not(.ui-icon){font-size:10px}.brand-proof{width:20px;height:20px;position:absolute;right:28px;bottom:28px}.chat-navigation{margin-top:28px}</style></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');app.setPath('userData',process.env.ICON_TEST_PROFILE);
      const fs=require('node:fs/promises'),path=require('node:path');app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:660,height:570,show:false,webPreferences:{contextIsolation:true,sandbox:true,backgroundThrottling:false}});
        const js=async code=>{try{return await win.webContents.executeJavaScript('(()=>{'+code+'})()',true)}catch(error){throw new Error('Fixture script failed: '+code+'\n'+String(error))}},sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=2)process.stderr.write(message+'\n')});
        const requests=[];win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,callback)=>{requests.push(details.url);callback({cancel:true})});
        try{
          await win.loadFile(process.env.ICON_TEST_HTML);await sleep(350);const themes=[];
          for(const [name,className] of [['light',''],['dark','theme-dark'],['glass','theme-dark theme-glass']]){
            await js('document.documentElement.className='+JSON.stringify(className));await sleep(180);
            const state=await js('return window.iconSnapshot()');
            const image=await win.webContents.capturePage();if(image.isEmpty())throw new Error('No icon pixels');
            const bitmap=image.toBitmap(),size=image.getSize();
            // DOM boxes use CSS pixels; Retina captures use physical pixels.
            const scaleX=size.width/state.viewport.width,scaleY=size.height/state.viewport.height;
            const pixel=(x,y)=>{const i=(y*size.width+x)*4;return [bitmap[i+2],bitmap[i+1],bitmap[i]]};
            const background=state.panelBackground.match(/\d+/g).map(Number);
            const ink=state.masks.map(({box,color})=>{
              const target=color.match(/\d+/g).map(Number);let visible=0,maxCoverage=0;
              const channel=[0,1,2].sort((a,b)=>Math.abs(target[b]-background[b])-Math.abs(target[a]-background[a]))[0];
              for(let y=Math.ceil(box.y*scaleY);y<Math.floor((box.y+box.height)*scaleY);y++)for(let x=Math.ceil(box.x*scaleX);x<Math.floor((box.x+box.width)*scaleX);x++){
                const rgb=pixel(x,y);if(rgb.some((channel,i)=>Math.abs(channel-background[i])>30))visible++;
                maxCoverage=Math.max(maxCoverage,(rgb[channel]-background[channel])/(target[channel]-background[channel]));
              }
              return {visible,maxCoverage};
            });
            themes.push({name,state,ink});
            if(process.env.ICON_TEST_CAPTURES)await fs.writeFile(path.join(process.env.ICON_TEST_CAPTURES,'icons-'+name+'.png'),image.toPNG());
          }
          await js('document.querySelector(".chat-navigation-button:not(:disabled)").focus()');win.webContents.focus();
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Space'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Space'});await sleep(50);
          const button=await js('const r=document.querySelector(".chat-navigation-button:disabled").getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}');
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...button});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...button});await sleep(50);
          const interaction=await js('return window.iconSnapshot()');
          process.stdout.write('ICON_TEST_RESULT:'+JSON.stringify({themes,requests,interaction})+'\n');app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--force-device-scale-factor=${deviceScale}`, `--user-data-dir=${profilePath}`, mainPath], {
        cwd: repoRoot,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", ICON_TEST_PROFILE: profilePath, ICON_TEST_HTML: htmlPath, ICON_TEST_CAPTURES: process.env.UI_ICON_CAPTURE_DIR ?? "" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = ""; let stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Icon harness timed out. ${stderr}`)); }, 15_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(`Icon harness exited ${code}. ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("ICON_TEST_RESULT:"));
    if (!line) throw new Error(`No icon result: ${output}`);
    const result = JSON.parse(line.slice("ICON_TEST_RESULT:".length));
    expect(result.requests).toEqual([]);
    for (const { name, state, ink } of result.themes) {
      expect(state.masks).toHaveLength(17);
      expect(state.preferenceName).toBe("Preferences");
      expect(state.brandFilter).toBe("none");
      for (const mask of state.masks) {
        expect(mask.box.width).toBe(16);expect(mask.box.height).toBe(16);
        expect(mask).toMatchObject({ background: mask.color, maskSize: "contain", filter: "none", shadow: "none" });
        expect(mask.mask).toContain("data:image/svg+xml");
      }
      for (const [index, pixel] of ink.entries()) {
        expect(pixel.visible, `${name} ${state.masks[index].name} visible ink`).toBeGreaterThan(10);
        // Small curved exports can be entirely antialiased on a fractional grid.
        expect(pixel.maxCoverage, `${name} ${state.masks[index].name} inherited color`).toBeGreaterThan(.3);
      }
      for (const shape of state.shapes) {
        expect(shape.box).toMatchObject({ width: 16, height: 16 });expect(shape.clipped, shape.name).toBe(false);
        for (const stroke of shape.strokes) expect(stroke).toEqual({ width: "1.4px", cap: "round", join: "round", vector: "non-scaling-stroke" });
      }
      expect(state.buttons.map(({ width, height, disabled }: { width: number; height: number; disabled: boolean }) => ({ width, height, disabled }))).toEqual([{ width: 28, height: 28, disabled: false }, { width: 28, height: 28, disabled: true }]);
    }
    expect(result.interaction).toMatchObject({ backCalls: 1, forwardCalls: 0 });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 25_000);
