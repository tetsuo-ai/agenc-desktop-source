import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const command = "printf '%s\\n' 'ready' && cd /workspace/project && npm run typecheck; npm run test | tee /tmp/permission-test-output.log && printf '%s' '" + "complete-chain-".repeat(16) + "'";
const filePath = "/workspace/" + "long-directory-name/".repeat(16) + "permission-request.tsx";

it("renders a compact permission sheet and preserves native decisions, editable typing, and special permission payloads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-permission-request-"));
  const captures = process.env.AGENC_PERMISSION_REQUEST_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-permission-request-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {PermissionDialog} from './src/renderer/src/components/PermissionDialog.tsx';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        let generation=0,responses=[],keys=[],clicks=[],current;
        const base={sessionId:'fixture-session',toolName:'Bash',reason:'Fixture permission check'};
        const reset=(variant='ordinary')=>{
          generation++;responses=[];keys=[];clicks=[];
          current={...base,pendingId:'fixture-'+generation,input:{command:window.fixtureCommand,description:'Full chained command',metadata:{retained:true}}};
          if(variant==='path')current={...current,toolName:'Edit',input:{file_path:window.fixturePath,old_string:'before',new_string:'after'}};
          // Core's own shape (runtime/src/session/event-log.ts, FileWriteApprovalPreview): never a plain string.
          if(variant==='writeExisting')current={...current,toolName:'Write',fileWritePreview:{kind:'existing',content:'old line 1\nold line 2'},input:{file_path:'/tmp/example.txt',content:'new line 1\nnew line 2'}};
          if(variant==='writeMissing')current={...current,toolName:'Write',fileWritePreview:{kind:'missing'},input:{file_path:'/tmp/new-file.txt',content:'new line 1\nnew line 2'}};
          if(variant==='writeUnavailable')current={...current,toolName:'Write',fileWritePreview:{kind:'unavailable',reason:'file is a symlink outside the workspace'},input:{file_path:'/tmp/example.txt',content:'new line 1\nnew line 2'}};
          // No fileWritePreview at all: Core never sent one, or the decoder
          // dropped a malformed one. A write-family tool must still warn.
          if(variant==='writeNoPreview')current={...current,toolName:'Write',input:{file_path:'/tmp/example.txt',content:'new line 1\nnew line 2'}};
          // A CR-only (classic Mac) file: line breaks are '\r', not '\n'.
          if(variant==='writeExistingCR')current={...current,toolName:'Write',fileWritePreview:{kind:'existing',content:'line one\rline two\rline three'},input:{file_path:'/tmp/example.txt',content:'x'}};
          if(variant==='question')current={...current,toolName:'AskUserQuestion',input:{metadata:'preserve-me',questions:[
            {question:'Choose a format',header:'Format',options:[{label:'Text',description:'Readable text',preview:'Plain readable text output'},{label:'JSON',description:'Structured output'}]},
            {question:'Add a note',options:[{label:'No note'}]},
          ]}};
          if(variant==='multi')current={...current,toolName:'AskUserQuestion',input:{questions:[
            {question:'Pick toppings',header:'Toppings',multiSelect:true,options:[{label:'Cheese'},{label:'Olives'},{label:'Mushrooms'}]},
          ]}};
          if(variant==='plan')current={...current,toolName:'ExitPlanMode',input:{plan:'Fixture plan'}};
          flushSync(()=>root.render(<>
            <div className="composer fixture-composer"><textarea id="draft" aria-label="Draft"/><div id="editable" contentEditable suppressContentEditableWarning tabIndex={0} aria-label="Editable draft"/></div>
            <PermissionDialog key={generation} permission={current} onRespond={(pendingId,decision)=>responses.push({pendingId,decision})}/>
          </>));
          document.activeElement?.blur();
        };
        document.addEventListener('keydown',event=>keys.push({key:event.key,repeat:event.repeat,trusted:event.isTrusted,target:event.target.id||event.target.tagName}));
        document.addEventListener('click',event=>{const button=event.target.closest?.('.perm-sheet button');if(button)clicks.push({choice:button.dataset.permissionChoice??null,trusted:event.isTrusted});});
        const rect=node=>{const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
        const token=(name,property='color')=>{const node=document.createElement('span');node.style[property]='var('+name+')';document.body.append(node);const value=getComputedStyle(node)[property];node.remove();return value;};
        const rgba=value=>{const channels=value.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];return [channels[0]??0,channels[1]??0,channels[2]??0,channels[3]??1];};
        const blend=(front,back)=>[0,1,2].map(index=>front[index]*front[3]+back[index]*(1-front[3]));
        const background=node=>{let color=[255,255,255];const ancestors=[];for(let n=node;n;n=n.parentElement)ancestors.unshift(n);for(const ancestor of ancestors)color=blend(rgba(getComputedStyle(ancestor).backgroundColor),color);return color;};
        const luminance=color=>color.map(value=>{value/=255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
        const contrast=node=>{
          const bg=background(node),fg=rgba(getComputedStyle(node).color);let opacity=1;
          for(let n=node;n;n=n.parentElement)opacity*=Number(getComputedStyle(n).opacity);
          fg[3]*=opacity;const a=luminance(bg),b=luminance(blend(fg,bg));return {opacity,ratio:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)};
        };
        const snapshot=()=>{
          const sheet=document.querySelector('.perm-sheet'),summary=sheet.querySelector('.permission-request-summary');
          const details=sheet.querySelector('.permission-request-details'),drawer=sheet.querySelector('.perm-sheet-drawer');
          const bounds=rect(sheet),buttons=[...sheet.querySelectorAll('.permission-request-actions button')];
          const texts=[];const walker=document.createTreeWalker(sheet,NodeFilter.SHOW_TEXT);let text;
          while(text=walker.nextNode()){
            const node=text.parentElement;
            if(!text.textContent.trim()||node.closest('.perm-sheet-drawer:not(.open)'))continue;
            const style=getComputedStyle(node),color=contrast(node);
            if(style.display!=='none'&&style.visibility!=='hidden'&&color.opacity>0.01)texts.push({text:text.textContent.trim(),contrast:color.ratio});
          }
          const style=getComputedStyle(sheet),primary=sheet.querySelector('.permission-decision.primary'),deny=sheet.querySelector('.permission-decision.deny');
          return {variant:sheet.className,viewport:innerWidth,bounds,composer:rect(document.querySelector('.composer')),role:sheet.getAttribute('role'),modal:sheet.getAttribute('aria-modal'),
            appearance:{background:style.backgroundColor,radius:style.borderRadius,bottomBorder:style.borderBottomWidth,shadow:style.boxShadow,
              summaryBorder:summary?getComputedStyle(summary).borderTopWidth:null,
              icon:sheet.querySelector('.permission-request-header > svg')?getComputedStyle(sheet.querySelector('.permission-request-header > svg')).color:null,
              primary:primary?getComputedStyle(primary).backgroundColor:null,deny:deny?getComputedStyle(deny).color:null},
            actionGroup:{background:getComputedStyle(sheet.querySelector('.permission-request-actions')??sheet).backgroundColor,border:getComputedStyle(sheet.querySelector('.permission-request-actions')??sheet).borderTopWidth},
            tokens:{surface:token('--menu-surface','backgroundColor'),inset:token('--ui-surface-0','backgroundColor'),text:token('--ui-text'),radius:token('--radius-surface','borderRadius'),shadow:token('--ui-shadow','boxShadow'),muted:token('--ui-text-muted'),focus:token('--ui-input-focus')},
            heading:sheet.querySelector('h2')?.textContent??null,titleLinked:!!sheet.querySelector('h2')?.id&&sheet.getAttribute('aria-labelledby')===sheet.querySelector('h2').id,
            tool:sheet.querySelector('.permission-request-tool')?.textContent??null,
            toolTitle:sheet.querySelector('.permission-request-tool')?.getAttribute('title')??null,
            summary:summary?{text:summary.textContent,whiteSpace:getComputedStyle(summary).whiteSpace,overflow:getComputedStyle(summary).overflow,textOverflow:getComputedStyle(summary).textOverflow,clientWidth:summary.clientWidth,scrollWidth:summary.scrollWidth}:null,
            buttons:buttons.map(button=>({choice:button.dataset.permissionChoice,text:button.textContent.trim(),title:button.title,outline:getComputedStyle(button).outlineColor,background:getComputedStyle(button).backgroundColor,color:getComputedStyle(button).color,border:getComputedStyle(button).borderTopWidth,...rect(button)})),
            hintCount:sheet.querySelectorAll('.permission-request-actions .perm-choice-hint').length,
            details:details?{expanded:details.getAttribute('aria-expanded'),controls:details.getAttribute('aria-controls'),drawerId:drawer?.id??null,text:drawer?.textContent??null}:null,
            noHorizontalOverflow:document.documentElement.scrollWidth<=innerWidth&&sheet.scrollWidth<=sheet.clientWidth,
            controlsInside:buttons.every(button=>{const r=rect(button);return r.x>=bounds.x&&r.right<=bounds.right;}),texts,
            pendingId:current.pendingId,input:current.input,responses:JSON.parse(JSON.stringify(responses)),keys:[...keys],clicks:[...clicks],
            focusedChoice:document.activeElement?.dataset.permissionChoice??null,
            draft:document.getElementById('draft').value,editable:document.getElementById('editable').textContent,
            question:sheet.querySelector('.ask-question')?.textContent??null,
            filePreviewLabel:sheet.querySelector('.perm-sheet-file-preview-label')?.textContent??null,
            filePreview:sheet.querySelector('.perm-sheet-file-preview-body')?.textContent??null,
            filePreviewBox:(()=>{const node=sheet.querySelector('.perm-sheet-file-preview-body');if(!node)return null;const s=getComputedStyle(node);return {maxHeight:s.maxHeight,overflowY:s.overflowY,childElementCount:node.childElementCount};})(),
            // Always visible: never inside the collapsed Details, so an
            // overwrite cannot be approved without this line on screen.
            writeStatus:sheet.querySelector('.permission-request-write-status')?.textContent??null,
            askOptions:[...sheet.querySelectorAll('.perm-choice')].map(button=>{
              const previewNode=button.querySelector('.perm-choice-preview');
              const previewStyle=previewNode?getComputedStyle(previewNode):null;
              return {
                label:button.querySelector('.perm-choice-label')?.textContent??null,
                preview:previewNode?.textContent??null,
                previewBox:previewStyle?{maxHeight:previewStyle.maxHeight,overflowY:previewStyle.overflowY,childElementCount:previewNode.childElementCount}:null,
                picked:button.classList.contains('picked'),
                pressed:button.getAttribute('aria-pressed'),
              };
            }),
            confirmButton:(()=>{const button=sheet.querySelector('.ask-multi-confirm');return button?{text:button.textContent.trim(),disabled:button.disabled}:null;})(),
          };
        };
        window.permissionFixture={reset,snapshot,
          focus:selector=>document.querySelector(selector).focus(),
          point:selector=>{const node=document.querySelector(selector);if(!node)throw Error('Missing control '+selector);const r=rect(node);return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};},
          captureRect:()=>{const r=rect(document.querySelector('.perm-sheet'));return {x:Math.max(0,Math.floor(r.x-8)),y:Math.max(0,Math.floor(r.y-8)),width:Math.min(innerWidth,Math.ceil(r.width+16)),height:Math.ceil(r.height+16)};},
          frames:async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return snapshot();},
        };
      `, resolveDir: repo, sourcefile: "permission-request-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture-composer{position:fixed;left:0;right:0;bottom:16px;height:80px;margin:0;padding:0}.fixture-composer textarea,.fixture-composer [contenteditable]{width:100px;height:30px;font-size:14px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.PERMISSION_REQUEST_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.permissionFixture.frames();');
        const reset=async variant=>{win.webContents.sendInputEvent({type:'mouseMove',x:0,y:0});await js('window.permissionFixture.reset('+JSON.stringify(variant??'ordinary')+');');await wait(250);return snapshot();};
        // Enter needs its native char event to exercise Chromium's default button activation.
        const key=async(code,modifiers=[],typeText=true)=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code,modifiers});if(typeText&&(code==='Enter'||code.length===1))win.webContents.sendInputEvent({type:'char',keyCode:code==='Enter'?'\r':code,modifiers});win.webContents.sendInputEvent({type:'keyUp',keyCode:code,modifiers});return snapshot();};
        const click=async selector=>{const point=await js('return window.permissionFixture.point('+JSON.stringify(selector)+');');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(270);return snapshot();};
        const capture=async name=>{if(!process.env.PERMISSION_REQUEST_CAPTURES)return;const rect=await js('return window.permissionFixture.captureRect();');const image=await win.webContents.capturePage(rect);if(image.isEmpty())throw Error('Empty permission capture');await fs.writeFile(path.join(process.env.PERMISSION_REQUEST_CAPTURES,name+'.png'),image.toPNG());};
        try{
          await win.loadFile(process.env.PERMISSION_REQUEST_HTML);
          await js('window.fixtureCommand='+JSON.stringify(process.env.PERMISSION_REQUEST_COMMAND)+';window.fixturePath='+JSON.stringify(process.env.PERMISSION_REQUEST_PATH)+';');
          const appearances=[];
          for(const width of [900,360]){
            win.setContentSize(width,650);
            for(const [themeName,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
              await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
              const collapsed=await reset();await capture(themeName+'-'+width);
              const expanded=await click('.permission-request-details');
              const closed=await click('.permission-request-details');
              appearances.push({themeName,collapsed,expanded,closed});
            }
          }
          win.setContentSize(900,650);
          const zoomed=[];
          for(const zoom of [13/14,18/14]){
            await js('document.documentElement.style.zoom='+JSON.stringify(String(zoom))+';');
            zoomed.push({zoom,state:await reset()});
          }
          await js('document.documentElement.style.zoom="";');
          const pathRequest=await reset('path');
          // Before the structured fileWritePreview is rendered, an object in
          // this slot throws inside React's render (not a string child); captured
          // rather than left to crash the whole harness run.
          const captureReset=async variant=>{
            try{return await reset(variant);}catch(error){return {error:String((error&&error.message)||error)};}
          };
          const captureClick=async selector=>{
            try{return await click(selector);}catch(error){return {error:String((error&&error.message)||error)};}
          };
          // An overwrite must read as one without expanding anything: this is
          // the state right after the card appears, with nothing clicked yet.
          const writeExistingDefault=await captureReset('writeExisting');
          const writeExistingClosed=await captureClick('.permission-request-details');
          const writeMissingDefault=await captureReset('writeMissing');
          const writeUnavailableDefault=await captureReset('writeUnavailable');
          const writeNoPreviewDefault=await captureReset('writeNoPreview');
          const writeExistingCRDefault=await captureReset('writeExistingCR');
          const keyboard=[],mouse=[];
          for(const choice of ['1','2','3']){await reset();keyboard.push({choice,state:await key(choice)});await reset();mouse.push({choice,state:await click('[data-permission-choice="'+choice+'"]')});}
          await reset();await js('window.permissionFixture.focus('+JSON.stringify('[data-permission-choice="3"]')+');');const denyEnter=await key('Enter');
          await reset();const defaultEnter=await key('Enter');
          await reset();await js('window.permissionFixture.focus(".permission-request-details");');const detailsEnter=await key('Enter');
          await reset();await js('window.permissionFixture.focus(".permission-request-details");');const keyboardFocus=await key('Tab');
          const typing=[];
          for(const selector of ['#draft','#editable']){
            await reset();await js('window.permissionFixture.focus('+JSON.stringify(selector)+');');
            for(const digit of ['1','2','3'])await key(digit);
            typing.push({selector,state:await key('Enter')});
          }
          const ignored=[];
          for(const modifiers of [['control'],['meta'],['alt'],['shift'],['isAutoRepeat']]){
            await reset();await key('1',modifiers,false);ignored.push({modifiers,state:await key('Enter',modifiers,false)});
          }
          const questionStart=await reset('question');await key('2');const questionNext=await snapshot();
          await js('window.permissionFixture.focus(".ask-free input");');win.webContents.focus();await win.webContents.insertText('Custom 123 note');
          const questionTyping=await snapshot(),questionAnswered=await key('Enter');
          const multiStart=await reset('multi');
          const multiAfterFirstDigit=await key('1');
          const multiAfterThirdDigit=await key('3');
          // Before the Confirm control exists this throws (missing control);
          // captured rather than left to crash the whole harness run.
          let multiAfterConfirmClick;
          try { multiAfterConfirmClick=await click('.ask-multi-confirm'); }
          catch(error){ multiAfterConfirmClick={error:String((error&&error.message)||error)}; }
          await reset('plan');const planApproved=await key('1');await reset('plan');const planRevised=await key('2');
          const result={appearances,zoomed,pathRequest,writeExistingDefault,writeExistingClosed,writeMissingDefault,writeUnavailableDefault,writeNoPreviewDefault,writeExistingCRDefault,keyboard,mouse,denyEnter,defaultEnter,detailsEnter,keyboardFocus,typing,ignored,questionStart,questionNext,questionTyping,questionAnswered,multiStart,multiAfterFirstDigit,multiAfterThirdDigit,multiAfterConfirmClick,planApproved,planRevised,network,errors};
          await new Promise(resolve=>process.stdout.write('PERMISSION_REQUEST_RESULT:'+JSON.stringify(result)+'\n',resolve));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PERMISSION_REQUEST_PROFILE: profile,
          PERMISSION_REQUEST_HTML: html, PERMISSION_REQUEST_CAPTURES: captures, PERMISSION_REQUEST_COMMAND: command, PERMISSION_REQUEST_PATH: filePath },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Permission harness timed out: " + stderr)); }, 30_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Permission harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("PERMISSION_REQUEST_RESULT:"));
    if (!line) throw Error("Missing permission harness result: " + output);
    const result = JSON.parse(line.slice("PERMISSION_REQUEST_RESULT:".length));
    if (captures) {
      await writeFile(join(captures, "metrics.json"), JSON.stringify(result, null, 2));
      console.log("Permission request screenshots: " + captures);
    }
    for (const { themeName, collapsed, expanded, closed } of result.appearances) {
      expect(collapsed).toMatchObject({ heading: "Permission required", tool: "Run a command", toolTitle: "Bash", role: "dialog", titleLinked: true, hintCount: 0, noHorizontalOverflow: true, controlsInside: true });
      expect(collapsed.modal).not.toBe("true");
      expect(collapsed.bounds.x).toBeCloseTo(collapsed.composer.x);
      expect(collapsed.bounds.width).toBeCloseTo(collapsed.composer.width);
      expect(collapsed.composer.y - collapsed.bounds.bottom).toBeCloseTo(8);
      expect(collapsed.appearance).toEqual({ background: collapsed.tokens.surface, radius: collapsed.tokens.radius,
        bottomBorder: "1px", shadow: collapsed.tokens.shadow, summaryBorder: "0px",
        icon: collapsed.tokens.muted, primary: "rgba(0, 0, 0, 0)", deny: collapsed.tokens.text });
      expect(collapsed.actionGroup).toEqual({background:collapsed.tokens.inset,border:"1px"});
      for (const button of collapsed.buttons) {
        expect(button.background).toBe("rgba(0, 0, 0, 0)");
        expect(button.color).toBe(collapsed.tokens.text);
        expect(button.border).toBe("0px");
        expect(button.height).toBe(collapsed.buttons[0].height);
      }
      expect(collapsed.summary).toMatchObject({ text: command, whiteSpace: "nowrap", textOverflow: "ellipsis" });
      expect(collapsed.summary.scrollWidth).toBeGreaterThan(collapsed.summary.clientWidth);
      expect(collapsed.buttons.map((button: { choice: string }) => button.choice)).toEqual(["3", "2", "1"]);
      expect(collapsed.buttons.every((button: { title: string }) => button.title.length > 0)).toBe(true);
      if (collapsed.viewport === 900) expect.soft(collapsed.bounds.height).toBeLessThanOrEqual(160);
      for (const state of [collapsed, expanded, closed]) {
        expect(state.noHorizontalOverflow, `${themeName} at ${state.viewport}px`).toBe(true);
        expect(state.bounds.x).toBeGreaterThanOrEqual(0);
        expect(state.bounds.right).toBeLessThanOrEqual(state.viewport);
        expect(state.responses).toEqual([]);
        // A non-write tool (Bash) never gets the write-family warning.
        expect(state.writeStatus).toBeNull();
        for (const text of state.texts) expect(text.contrast, `${themeName} at ${state.viewport}px: ${text.text}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(collapsed.details.expanded).toBe("false");
      expect(expanded.details.expanded).toBe("true");
      expect(expanded.details.controls).toBeTruthy();
      expect(expanded.details.controls).toBe(expanded.details.drawerId);
      expect(JSON.parse(expanded.details.text)).toEqual(expanded.input);
      expect(JSON.parse(expanded.details.text).command).toBe(command);
      expect(closed.details.expanded).toBe("false");
    }
    expect(result.pathRequest.summary.text).toBe(filePath);
    // Core attaches a file preview only to Write, so an Edit without one is
    // normal and must not carry the missing-preview warning.
    expect(result.pathRequest.writeStatus).toBeNull();
    // Whether a write overwrites, creates or could not be read is stated in
    // the open, always-visible part of the sheet, never only inside the
    // collapsed Details: an overwrite must not be approvable unseen.
    // Core's own three states (FileWriteApprovalPreview) each render explicitly.
    expect(result.writeExistingDefault.error).toBeUndefined();
    expect(result.writeExistingDefault.writeStatus).toBe("Overwrites an existing file (2 lines).");
    // An overwrite opens its preview by default: no click needed to see it.
    expect(result.writeExistingDefault.details.expanded).toBe("true");
    expect(result.writeExistingDefault.filePreviewLabel).toBeTruthy();
    expect(result.writeExistingDefault.filePreview).toBe("old line 1\nold line 2");
    expect(result.writeExistingDefault.filePreviewBox).toEqual({ maxHeight: "180px", overflowY: "auto", childElementCount: 0 });
    expect(result.writeExistingDefault.input).toEqual({ file_path: "/tmp/example.txt", content: "new line 1\nnew line 2" });
    expect(result.writeExistingDefault.details.text).toContain(JSON.stringify(result.writeExistingDefault.input.content).slice(1, -1));
    // Still an ordinary, working disclosure: one click closes it again.
    expect(result.writeExistingClosed.error).toBeUndefined();
    expect(result.writeExistingClosed.details.expanded).toBe("false");
    expect(result.writeExistingClosed.writeStatus).toBe("Overwrites an existing file (2 lines).");

    expect(result.writeMissingDefault.error).toBeUndefined();
    expect(result.writeMissingDefault.writeStatus).toMatch(/new file/i);
    expect(result.writeMissingDefault.details.expanded).toBe("false");
    expect(result.writeMissingDefault.filePreview).toBeNull();

    expect(result.writeUnavailableDefault.error).toBeUndefined();
    expect(result.writeUnavailableDefault.writeStatus).toBe("Could not read the current file: file is a symlink outside the workspace");
    expect(result.writeUnavailableDefault.details.expanded).toBe("false");
    expect(result.writeUnavailableDefault.filePreview).toBeNull();

    // No valid preview at all (never sent, or a malformed one the decoder
    // dropped) still must not read as safe for a write-family tool.
    expect(result.writeNoPreviewDefault.error).toBeUndefined();
    expect(result.writeNoPreviewDefault.writeStatus).toBe("The current file could not be checked. Approving may overwrite it.");
    expect(result.writeNoPreviewDefault.filePreview).toBeNull();

    // A CR-only (classic Mac) file: '\r' line breaks count too.
    expect(result.writeExistingCRDefault.error).toBeUndefined();
    expect(result.writeExistingCRDefault.writeStatus).toBe("Overwrites an existing file (3 lines).");
    for (const {zoom, state} of result.zoomed) {
      expect(Math.abs(state.bounds.x - state.composer.x)).toBeLessThan(0.1);
      expect(Math.abs(state.bounds.width - state.composer.width)).toBeLessThan(0.1);
      expect(Math.abs(state.composer.y - state.bounds.bottom - 8 * zoom)).toBeLessThan(0.1);
      expect(state.controlsInside).toBe(true);
    }
    const decisions: Record<string, object> = {
      "1": { behavior: "allow", scope: "once" },
      "2": { behavior: "allow", scope: "session" },
      "3": { behavior: "deny", reason: "denied in AgenC Desktop" },
    };
    for (const { choice, state } of [...result.keyboard, ...result.mouse]) {
      expect(state.responses).toEqual([{ pendingId: state.pendingId, decision: decisions[choice] }]);
    }
    expect(result.denyEnter.responses).toEqual([{ pendingId: result.denyEnter.pendingId, decision: decisions["3"] }]);
    expect(result.denyEnter.clicks.some((click: { choice: string; trusted: boolean }) => click.choice === "3" && click.trusted)).toBe(true);
    expect(result.keyboardFocus.focusedChoice).toBe("3");
    expect(result.defaultEnter.responses).toEqual([]);
    expect(result.detailsEnter.responses).toEqual([]);
    expect(result.detailsEnter.details.expanded).toBe("true");
    for (const { selector, state } of result.typing) {
      expect(state.responses, selector).toEqual([]);
      expect(selector === "#draft" ? state.draft : state.editable).toContain("123");
      expect(state.keys.map((key: { key: string }) => key.key)).toEqual(["1", "2", "3", "Enter"]);
      expect(state.keys.every((key: { trusted: boolean }) => key.trusted)).toBe(true);
    }
    for (const { modifiers, state } of result.ignored) {
      expect(state.responses, modifiers.join(",")).toEqual([]);
      expect(state.keys).toHaveLength(2);
      expect(state.keys.every((key: { trusted: boolean }) => key.trusted)).toBe(true);
      if (modifiers.includes("isAutoRepeat")) expect(state.keys.every((key: { repeat: boolean }) => key.repeat)).toBe(true);
    }
    expect(result.questionStart.variant).toBe("perm-sheet ask-sheet");
    expect(result.questionStart.bounds.x - result.questionStart.composer.x).toBeCloseTo(22);
    expect(result.questionStart.composer.y - result.questionStart.bounds.bottom).toBeCloseTo(0);
    expect(result.questionNext.question).toBe("Add a note");
    expect(result.questionNext.responses).toEqual([]);
    expect(result.questionTyping.responses).toEqual([]);
    expect(result.questionAnswered.responses).toEqual([{ pendingId: result.questionAnswered.pendingId, decision: {
      behavior: "allow", scope: "once", askUserQuestionInput: { ...result.questionStart.input, answers: { "Choose a format": "JSON", "Add a note": "Custom 123 note" } },
    } }]);
    // An AskUserQuestion option's preview shows next to its description, as a
    // bounded, scrollable, plain-text block.
    expect(result.questionStart.askOptions[0]).toMatchObject({ label: "Text", preview: "Plain readable text output" });
    expect(result.questionStart.askOptions[0].previewBox).toEqual({ maxHeight: "90px", overflowY: "auto", childElementCount: 0 });
    expect(result.questionStart.askOptions[1].preview).toBeNull();

    // A multiSelect question: digits toggle options and never submit by
    // themselves; only the explicit Confirm action answers the question, with
    // every picked label joined the way Core's own picker joins them.
    expect(result.multiStart.confirmButton).toMatchObject({ disabled: true });
    expect(result.multiStart.askOptions.map((option: { picked: boolean }) => option.picked)).toEqual([false, false, false]);
    expect(result.multiAfterFirstDigit.responses).toEqual([]);
    expect(result.multiAfterFirstDigit.askOptions.map((option: { picked: boolean }) => option.picked)).toEqual([true, false, false]);
    expect(result.multiAfterFirstDigit.confirmButton).toMatchObject({ disabled: false });
    expect(result.multiAfterThirdDigit.responses).toEqual([]);
    expect(result.multiAfterThirdDigit.askOptions.map((option: { picked: boolean }) => option.picked)).toEqual([true, false, true]);
    expect(result.multiAfterConfirmClick.responses).toEqual([{ pendingId: result.multiAfterConfirmClick.pendingId, decision: {
      behavior: "allow", scope: "once", askUserQuestionInput: { ...result.multiStart.input, answers: { "Pick toppings": "Cheese, Mushrooms" } },
    } }]);

    for (const [state, action] of [[result.planApproved, "approve"], [result.planRevised, "revise"]]) {
      expect(state.variant).toBe("perm-sheet ask-sheet");
      expect(state.responses).toEqual([{ pendingId: state.pendingId, decision: { behavior: "allow", scope: "once", exitPlan: { action } } }]);
    }
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 40_000);
