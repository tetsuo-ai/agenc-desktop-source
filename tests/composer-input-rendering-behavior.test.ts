import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("paints composer text once and aligns its editable and highlighted layers inside the real app shell", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-composer-input-"));
  const captures = process.env.AGENC_COMPOSER_INPUT_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-composer-input-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  const plain = "Every letter should appear exactly once.";
  const mentions = "Use @fixture-plugin to review this change.\n/fixture-skill explain the result.";
  const wrapped = Array.from({ length: 12 }, (_, index) =>
    `Line ${index + 1}: A long draft wraps naturally and keeps the caret aligned with every visible word. ${"additional words ".repeat(6)}`,
  ).join("\n");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import './src/renderer/styles.css';
        const calls={send:[],stop:[],bridge:[],inputs:[],scrolls:[]};
        settingsCache.plugins={plugins:[{id:'fixture-plugin@fixtures',name:'fixture-plugin',displayName:'Fixture plugin',description:'Test plugin',installed:true,enabled:true}],skills:[{id:'fixture:skill:fixture-skill',name:'Fixture skill',source:'fixture'}]};
        window.agenc=new Proxy({}, {get:(_,name)=>(...args)=>{if(name==='pluginStatus')return Promise.resolve(settingsCache.plugins);calls.bridge.push({name,args});return Promise.resolve(undefined);}});
        const root=createRoot(document.getElementById('root'));
        let disabled=false;
        const render=()=>flushSync(()=>root.render(<div className="app"><main className="main">
          <input id="other-field" aria-label="Other field"/><button id="other-button">Other control</button>
          <Composer running={false} disabled={disabled}
          onSend={(...args)=>{calls.send.push(args);return false;}} onStop={()=>calls.stop.push(true)}/></main></div>));
        render();
        const input=()=>document.querySelector('.composer textarea');
        const highlight=()=>document.querySelector('.composer-highlight');
        input().addEventListener('input',event=>calls.inputs.push({trusted:event.isTrusted,value:event.target.value}));
        input().addEventListener('scroll',event=>calls.scrolls.push({trusted:event.isTrusted,top:event.target.scrollTop}));
        const alpha=color=>color==='transparent'?0:color.startsWith('rgba(')?Number(color.match(/[\d.]+/g).at(-1)):1;
        const metrics=node=>{
          const style=getComputedStyle(node),rect=node.getBoundingClientRect();
          return {fontFamily:style.fontFamily,fontSize:style.fontSize,fontWeight:style.fontWeight,lineHeight:style.lineHeight,
            letterSpacing:style.letterSpacing,wordSpacing:style.wordSpacing,whiteSpace:style.whiteSpace,overflowWrap:style.overflowWrap,
            textIndent:style.textIndent,padding:style.padding,border:style.borderWidth,scrollbarGutter:style.scrollbarGutter,
            scrollbarWidth:style.scrollbarWidth,scrollbarDisplay:getComputedStyle(node,'::-webkit-scrollbar').display,
            clientWidth:node.clientWidth,clientHeight:node.clientHeight,scrollHeight:node.scrollHeight,scrollTop:node.scrollTop,
            fieldSizing:style.fieldSizing,inlineHeight:node.style.height,
            x:rect.x,y:rect.y,width:rect.width,height:rect.height,
            color:style.color,borderRadius:style.borderRadius,paintAlpha:alpha(style.webkitTextFillColor||style.color),opacity:Number(style.opacity)};
        };
        const caretBounds=()=>{
          const walker=document.createTreeWalker(highlight(),NodeFilter.SHOW_TEXT);
          let remaining=input().selectionEnd,node=walker.nextNode();
          while(node&&remaining>node.textContent.length){remaining-=node.textContent.length;node=walker.nextNode();}
          if(!node)return null;
          const range=document.createRange();range.setStart(node,remaining);range.collapse(true);
          const rect=range.getBoundingClientRect();return {x:rect.x,y:rect.y,bottom:rect.bottom,height:rect.height};
        };
        const snapshot=()=>{
          const editable=input(),visible=highlight(),control=metrics(editable),overlay=metrics(visible);
          const placeholder=getComputedStyle(editable,'::placeholder'),style=getComputedStyle(editable);
          const send=document.querySelector('.send-btn[data-action="send"]'),sendStyle=getComputedStyle(send),sendImage=send.querySelector('img');
          const imageStyle=sendImage?getComputedStyle(sendImage):null;
          return {theme:document.documentElement.className,appAncestor:editable.closest('.app')!==null,
            value:editable.value,selectionStart:editable.selectionStart,selectionEnd:editable.selectionEnd,
            visibleText:visible.textContent.replace(/\u200b/g,''),focused:document.activeElement===editable,
            activeElement:document.activeElement.id,ariaLabel:editable.getAttribute('aria-label'),disabled:editable.disabled,readOnly:editable.readOnly,
            control,overlay,visibleTextLayers:Number(control.paintAlpha*control.opacity>0)+Number(overlay.paintAlpha*overlay.opacity>0),
            placeholder:editable.placeholder,placeholderShown:editable.matches(':placeholder-shown'),placeholderAlpha:alpha(placeholder.color),
            caretAlpha:alpha(style.caretColor),caret:caretBounds(),
            customCaret:{visible:document.querySelector('.composer-caret-layer').dataset.visible==='true',
              idle:document.querySelector('.composer-caret-layer').dataset.idle==='true',
              animations:document.querySelector('.composer-caret').getAnimations({subtree:true}).length,
              active:editable.dataset.customCaret==='true',bounds:metrics(document.querySelector('.composer-caret')),
              shape:metrics(document.querySelector('.composer-caret-shape'))},
            mentions:[...visible.querySelectorAll('.composer-mention')].map(node=>({text:node.textContent,...metrics(node)})),
            pointerEvents:getComputedStyle(visible).pointerEvents,highlightAriaHidden:visible.getAttribute('aria-hidden'),
            send:{disabled:send.disabled,width:sendStyle.width,height:sendStyle.height,backgroundAlpha:alpha(sendStyle.backgroundColor),
              backgroundImage:sendStyle.backgroundImage,image:sendImage?{width:imageStyle.width,height:imageStyle.height,loaded:sendImage.complete&&sendImage.naturalWidth>0}:null},
          };
        };
        window.composerInput={snapshot,calls:()=>calls,
          setDisabled:next=>{disabled=next;render();},
          setReadOnly:next=>{input().readOnly=next;input().dispatchEvent(new Event('select'));},
          setHidden:next=>{
            if(next)Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});
            else delete document.hidden;
            document.dispatchEvent(new Event('visibilitychange'));
          },
          prepare:()=>{input().focus();input().select();},
          point:()=>{const rect=input().getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+Math.min(30,rect.height/2))};},
          captureRect:()=>{const rect=document.querySelector('.composer').getBoundingClientRect();return {x:Math.max(0,Math.floor(rect.x-8)),y:Math.max(0,Math.floor(rect.y-8)),width:Math.ceil(rect.width+16),height:Math.ceil(rect.height+16)};},
          frames:async()=>{await new Promise(resolve=>setTimeout(resolve,160));return snapshot();},
        };
      `, resolveDir: repo, sourcefile: "composer-input-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.app>.main{display:flex;flex-direction:column;justify-content:flex-end;min-width:0;padding:24px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.COMPOSER_INPUT_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:880,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
        win.webContents.session.setPermissionCheckHandler(()=>false);
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.composerInput.frames();');
        const key=(keyCode,modifiers=[])=>{win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});};
        const type=async value=>{await js('window.composerInput.prepare();');win.webContents.focus();if(value==='')key('Backspace');else await win.webContents.insertText(value);return snapshot();};
        const capture=async name=>{if(!process.env.COMPOSER_INPUT_CAPTURES)return;const rect=await js('return window.composerInput.captureRect();');const image=await win.webContents.capturePage(rect);if(image.isEmpty())throw Error('Empty composer capture');await fs.writeFile(path.join(process.env.COMPOSER_INPUT_CAPTURES,name+'.png'),image.toPNG());};
        const click=async selector=>{
          const point=await js('const node=document.querySelector('+JSON.stringify(selector)+');if(!node)throw Error("Missing click target");const r=node.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};');
          win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});
          win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(30);
        };
        try{
          await win.loadFile(process.env.COMPOSER_INPUT_HTML);await wait(150);
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          const initial=await snapshot();await capture('empty-initial');
          await click('#other-field');const otherField=await snapshot();
          await win.webContents.insertText('Focus stays here');
          const otherFieldValue=await js('return document.querySelector("#other-field").value;');
          await click('#other-button');const otherButton=await snapshot();
          await type('');await click('#other-button');const emptyBlur=await snapshot();
          await wait(800);const emptyBlurSettled=await snapshot();await capture('empty-unfocused');
          await type('Visible draft');await click('#other-button');const nonemptyBlur=await snapshot();
          await type('');await click('#other-button');
          await js('window.composerInput.setDisabled(true);');const disabled=await snapshot();
          await js('window.composerInput.setDisabled(false);');const reenabled=await snapshot();
          await js('window.composerInput.setReadOnly(true);');const readOnly=await snapshot();
          await js('window.composerInput.setReadOnly(false);');const writable=await snapshot();
          await js('window.composerInput.setHidden(true);');const hidden=await snapshot();
          await js('window.composerInput.setHidden(false);');const shown=await snapshot();
          const idle={initial,otherField,otherFieldValue,otherButton,emptyBlur,emptyBlurSettled,nonemptyBlur,disabled,reenabled,readOnly,writable,hidden,shown};
          const themes=[];
          for(const [name,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await wait(250);
            const empty=await type(''),plain=await type(process.env.COMPOSER_INPUT_PLAIN);await capture(name+'-plain');
            const mentions=await type(process.env.COMPOSER_INPUT_MENTIONS);await capture(name+'-mentions');
            const wrapped=await type(process.env.COMPOSER_INPUT_WRAPPED);await capture(name+'-wrapped-end');
            // Native wheel scrolling exercises React's scroll synchronization.
            const point=await js('return window.composerInput.point();');
            win.webContents.sendInputEvent({type:'mouseMove',...point});
            win.webContents.sendInputEvent({type:'mouseWheel',...point,deltaY:420,deltaX:0,canScroll:true});
            await wait(150);const scrolled=await snapshot();
            key('Home',['control']);await wait(80);const start=await snapshot();
            key('End',['control']);await wait(80);const end=await snapshot();
            themes.push({name,empty,plain,mentions,wrapped,scrolled,start,end});
          }
          win.setContentSize(420,650);await wait(150);const narrow=await type(process.env.COMPOSER_INPUT_WRAPPED);await capture('narrow-wrapped');
          const cleared=await type('');
          const styles=[];
          for(const style of ['pill','liquid','underline','block','ibeam']){
            await js('document.documentElement.dataset.caretStyle='+JSON.stringify(style)+';');
            await type('');await click('#other-button');const idle=await snapshot();
            await type('Smooth writing 👋 café');
            // The liquid style stretches for 160ms after the next layout frame.
            // Compare its settled shape with the static idle shape, not an in-flight transform.
            const state=await snapshot();await capture('cursor-'+style);styles.push({style,state,idle});
          }
          const zoomed=[];
          for(const zoom of [13/14,18/14]){
            win.webContents.setZoomFactor(zoom);await wait(80);
            zoomed.push({zoom,state:await type('A wrapped draft 👋 '+ 'with proportional text '.repeat(5))});
          }
          win.webContents.setZoomFactor(1);await wait(80);
          await js('document.querySelector("textarea").setSelectionRange(0,6);');const selected=await snapshot();
          await type('Composition');
          await js('document.querySelector("textarea").dispatchEvent(new CompositionEvent("compositionstart"));');const composing=await snapshot();
          await js('document.querySelector("textarea").dispatchEvent(new CompositionEvent("compositionend"));');const composed=await snapshot();
          const trailing=await type('First line\n');
          const pluginInsertions=[];
          for(const style of ['pill','liquid','underline','block','ibeam'])for(const draft of ['',process.env.COMPOSER_INPUT_WRAPPED]){
            await js('document.documentElement.dataset.caretStyle='+JSON.stringify(style)+';');
            await type(draft);
            await js('const input=document.querySelector("textarea");input.setSelectionRange(0,0);input.scrollTop=0;');
            await click('.add-btn');
            await click('.add-icon-plugin');
            const inserted=await snapshot();await capture('plugin-'+style+(draft?'long':'empty'));
            await win.webContents.insertText('continue');const continued=await snapshot();
            pluginInsertions.push({style,draft,inserted,continued});
          }
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await type('');await click('#other-button');const reducedIdle=await snapshot();
          const reduced=await type('Reduced motion');
          const animations=await js('return document.querySelector(".composer-caret").getAnimations({subtree:true}).length;');
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
          const forced=await snapshot();
          await type('');await click('#other-button');const forcedIdle=await snapshot();
          const result={idle,themes,narrow,cleared,styles,zoomed,selected,composing,composed,trailing,pluginInsertions,reducedIdle,reduced,animations,forced,forcedIdle,calls:await js('return window.composerInput.calls();'),network,errors};
          await new Promise(resolve=>process.stdout.write('COMPOSER_INPUT_RESULT:'+JSON.stringify(result)+'\n',resolve));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", COMPOSER_INPUT_PROFILE: profile,
          COMPOSER_INPUT_HTML: html, COMPOSER_INPUT_CAPTURES: captures, COMPOSER_INPUT_PLAIN: plain,
          COMPOSER_INPUT_MENTIONS: mentions, COMPOSER_INPUT_WRAPPED: wrapped }, stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Composer input harness timed out: " + stderr)); }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Composer input harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("COMPOSER_INPUT_RESULT:"));
    if (!line) throw Error("Missing composer input result: " + output);
    const result = JSON.parse(line.slice("COMPOSER_INPUT_RESULT:".length));
    for (const [name, state] of Object.entries(result.idle) as [string, any][]) {
      if (["otherFieldValue", "nonemptyBlur", "disabled", "readOnly", "hidden"].includes(name)) continue;
      expect(state, `empty ${name}: idle hint without focus`).toMatchObject({
        value: "", placeholder: "", focused: false, ariaLabel: "Message",
        customCaret: { visible: true, idle: true, active: false, animations: 0 },
      });
      expect(Math.abs(state.customCaret.bounds.x - state.control.x), `empty ${name}: initial insertion position`).toBeLessThan(1);
      expect(state.customCaret.bounds.opacity, `empty ${name}: stable opacity`).toBe(1);
    }
    expect(result.idle.otherField.activeElement).toBe("other-field");
    expect(result.idle.otherFieldValue).toBe("Focus stays here");
    for (const name of ["otherButton", "emptyBlur", "emptyBlurSettled", "reenabled", "writable", "shown"]) {
      expect(result.idle[name].activeElement, `empty ${name}: preserve other control focus`).toBe("other-button");
    }
    expect(result.idle.emptyBlur.customCaret.bounds).toEqual(result.idle.emptyBlurSettled.customCaret.bounds);
    expect(result.idle.nonemptyBlur).toMatchObject({ value: "Visible draft", focused: false, customCaret: { visible: false, active: false } });
    expect(result.idle.disabled).toMatchObject({ disabled: true, placeholder: "daemon offline, reconnect to continue", customCaret: { visible: false, active: false } });
    expect(result.idle.disabled.placeholderAlpha).toBeGreaterThan(0);
    expect(result.idle.readOnly).toMatchObject({ readOnly: true, customCaret: { visible: false, active: false } });
    expect(result.idle.hidden.customCaret).toMatchObject({ visible: false, active: false, animations: 0 });
    for (const theme of result.themes) {
      expect(theme.empty).toMatchObject({ value: "", placeholderShown: true, placeholder: "", ariaLabel: "Message", focused: true,
        customCaret: { visible: true, idle: false, active: true } });
      for (const state of [theme.empty, theme.plain, theme.mentions, theme.wrapped, theme.scrolled]) {
        for (const layer of [state.control, state.overlay]) {
          expect(layer.scrollbarWidth, `${theme.name}: hidden composer scrollbar`).toBe("none");
          expect(layer.scrollbarDisplay, `${theme.name}: hidden WebKit scrollbar`).toBe("none");
          expect(layer.scrollbarGutter, `${theme.name}: no empty scrollbar gutter`).toBe("auto");
          expect(Math.abs(layer.width - layer.clientWidth), `${theme.name}: full writing width`).toBeLessThan(1);
        }
      }
      expect(theme.plain.value).toBe(plain);
      expect(theme.empty.send.disabled).toBe(true);
      expect(theme.plain.send.disabled).toBe(false);
      for (const state of [theme.empty, theme.plain]) {
        expect(state.send, `${theme.name}: restored send control`).toMatchObject({
          width: "44px", height: "44px", backgroundAlpha: 0, backgroundImage: "none",
          image: { width: "20px", height: "20px", loaded: true },
        });
      }
      expect(theme.mentions.value).toBe(mentions);
      expect(theme.mentions.mentions.map((mention: { text: string }) => mention.text)).toEqual(["@fixture-plugin", "/fixture-skill"]);
      expect(theme.wrapped.value).toBe(wrapped);
      for (const state of [theme.plain, theme.mentions, theme.wrapped, theme.scrolled, theme.start, theme.end]) {
        expect(state).toMatchObject({ appAncestor: true, focused: true, visibleTextLayers: 1, pointerEvents: "none", highlightAriaHidden: "true" });
        expect(state.visibleText).toBe(state.value);
        expect(state.control.paintAlpha).toBe(0);
        expect(state.overlay.paintAlpha).toBeGreaterThan(0);
        expect(state.caretAlpha === 0 ? state.customCaret.active : !state.customCaret.active).toBe(true);
        if (state.customCaret.visible && state.caret) {
          expect(Math.abs(state.customCaret.bounds.x - state.caret.x), `${theme.name}: cursor x`).toBeLessThan(1);
          expect(Math.abs(state.customCaret.bounds.y - (state.caret.y + (state.caret.height - 18) / 2)), `${theme.name}: cursor y`).toBeLessThan(1);
        }
        for (const property of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "wordSpacing", "whiteSpace", "overflowWrap", "textIndent", "padding", "border", "scrollbarGutter", "clientWidth", "clientHeight"]) {
          expect(state.control[property], `${theme.name}: ${property}`).toBe(state.overlay[property]);
        }
        expect(Math.abs(state.control.scrollHeight - state.overlay.scrollHeight)).toBeLessThanOrEqual(1);
        expect(Math.abs(state.control.scrollTop - state.overlay.scrollTop)).toBeLessThanOrEqual(1);
        expect(Math.abs(state.control.x - state.overlay.x)).toBeLessThan(1);
        expect(Math.abs(state.control.y - state.overlay.y)).toBeLessThan(1);
      }
      for (const mention of theme.mentions.mentions) {
        expect(mention.paintAlpha).toBeGreaterThan(0);
        expect(mention.fontWeight).toBe(theme.mentions.control.fontWeight);
      }
      expect(theme.wrapped.control.scrollHeight).toBeGreaterThan(theme.wrapped.control.clientHeight * 2);
      expect(theme.wrapped.control.clientHeight).toBeLessThanOrEqual(220);
      // The control sizes itself to the draft from the stylesheet; no script
      // measures and writes a height per keystroke.
      for (const state of [theme.empty, theme.plain, theme.wrapped]) {
        expect(state.control.fieldSizing, `${theme.name}: field sizing`).toBe("content");
        expect(state.control.inlineHeight, `${theme.name}: inline height`).toBe("");
      }
      expect(theme.wrapped.control.clientHeight).toBeGreaterThan(theme.plain.control.clientHeight);
      expect(theme.plain.control.clientHeight).toBe(theme.empty.control.clientHeight);
      expect(theme.wrapped.control.scrollTop).toBeGreaterThan(0);
      expect(theme.scrolled.control.scrollTop).toBeLessThan(theme.wrapped.control.scrollTop);
      expect(theme.plain.caret.x).toBeGreaterThanOrEqual(theme.plain.control.x);
      expect(theme.plain.caret.x).toBeLessThanOrEqual(theme.plain.control.x + theme.plain.control.clientWidth);
      expect(theme.plain.caret.y).toBeGreaterThanOrEqual(theme.plain.control.y - 1);
      expect(theme.plain.caret.bottom).toBeLessThanOrEqual(theme.plain.control.y + theme.plain.control.clientHeight + 1);
    }
    expect(result.narrow.control.clientWidth).toBe(result.narrow.overlay.clientWidth);
    expect(Math.abs(result.narrow.control.scrollHeight - result.narrow.overlay.scrollHeight)).toBeLessThanOrEqual(1);
    expect(Math.abs(result.narrow.control.scrollTop - result.narrow.overlay.scrollTop)).toBeLessThanOrEqual(1);
    expect(result.narrow.visibleTextLayers).toBe(1);
    expect(result.cleared).toMatchObject({ value: "", placeholderShown: true });
    expect(result.cleared.placeholder).toBe("");
    expect(result.cleared.customCaret.visible).toBe(true);
    for(const {style,state,idle} of result.styles){
      expect(idle.customCaret, `${style}: saved style visible at rest`).toMatchObject({ visible: true, idle: true, active: false, animations: 0 });
      expect(idle.customCaret.shape.width, `${style}: same resting shape`).toBe(state.customCaret.shape.width);
      expect(idle.customCaret.shape.height, `${style}: same resting height`).toBe(state.customCaret.shape.height);
      expect(state.customCaret.visible,style).toBe(true);
      expect(state.customCaret.shape.width,style).toBe(style==='underline'?11:style==='block'?9:style==='liquid'?4:3);
      expect(state.customCaret.shape.height,style).toBe(style==='underline'?3:18);
      expect(state.customCaret.shape.borderRadius,style).toBe(style==='ibeam'?'1px':style==='block'?'3px':'2px');
    }
    expect(result.selected.customCaret.active).toBe(false);
    for(const {zoom,state} of result.zoomed){
      expect(state.customCaret.visible,`zoom ${zoom}`).toBe(true);
      expect(Math.abs(state.customCaret.bounds.x-state.caret.x),`zoom ${zoom}: x`).toBeLessThan(1);
      expect(Math.abs(state.customCaret.bounds.y-(state.caret.y+(state.caret.height-18)/2)),`zoom ${zoom}: y`).toBeLessThan(1);
    }
    expect(result.composing.customCaret.active).toBe(false);
    expect(result.composing.caretAlpha).toBeGreaterThan(0);
    expect(result.composed.customCaret.visible).toBe(true);
    expect(result.trailing.customCaret.visible).toBe(true);
    for(const {style,draft,inserted,continued} of result.pluginInsertions){
      const label=`${style}: Add plugin (${draft?'long':'empty'} draft)`;
      expect(inserted.value,label).toBe((draft?draft+'\n':'')+'@fixture-plugin ');
      expect(inserted.focused,label).toBe(true);
      expect(inserted.selectionStart,label).toBe(inserted.value.length);
      expect(inserted.selectionEnd,label).toBe(inserted.value.length);
      expect(inserted.customCaret.visible,label).toBe(true);
      expect(Math.abs(inserted.customCaret.bounds.x-inserted.caret.x),label).toBeLessThan(1);
      expect(Math.abs(inserted.customCaret.bounds.y-(inserted.caret.y+(inserted.caret.height-18)/2)),label).toBeLessThan(1);
      expect(continued.value,label).toBe(inserted.value+'continue');
    }
    expect(result.reduced.customCaret.visible).toBe(true);
    expect(result.reducedIdle.customCaret).toMatchObject({ visible: true, idle: true, active: false, animations: 0 });
    expect(result.animations).toBe(0);
    expect(result.forced.customCaret.active).toBe(false);
    expect(result.forcedIdle.customCaret).toMatchObject({ visible: false, active: false, animations: 0 });
    expect(result.calls.send).toEqual([]); expect(result.calls.stop).toEqual([]); expect(result.calls.bridge).toEqual([]);
    expect(result.calls.inputs.length).toBeGreaterThan(10);
    expect(result.calls.inputs.every((input: { trusted: boolean }) => input.trusted)).toBe(true);
    expect(result.calls.scrolls.some((scroll: { trusted: boolean }) => scroll.trusted)).toBe(true);
    expect(result.network).toEqual([]); expect(result.errors).toEqual([]);
    if (captures) console.log("Composer input screenshots: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 50_000);
