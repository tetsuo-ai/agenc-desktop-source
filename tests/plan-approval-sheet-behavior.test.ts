import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

/*
 * "Implement this plan?" used to render its heading and two buttons and
 * nothing else, while the ExitPlanMode request carried the whole plan: the
 * user approved blind. The fixture sends the request in the shape Core sent
 * it (rollout conv-mucy1frj, line 28234): the plan inside the tool input and
 * again as planContent, with the plan file path in both places.
 */

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const planPath = "/home/user/.agenc/plans/harbor-engine-c43c1bf4.md";

it("shows the plan an ExitPlanMode request asks the user to approve, and keeps both decisions on screen", async () => {
  const plan = await readFile(join(repo, "tests/fixtures/exit-plan-mode-plan.md"), "utf8");
  const directory = await mkdtemp(join(tmpdir(), "agenc-plan-approval-"));
  const captures = process.env.AGENC_PLAN_APPROVAL_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-plan-approval-captures-")) : "";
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
        let generation=0,responses=[],current=null,renderMs=0;
        const planPath=${JSON.stringify(planPath)};
        window.fixturePlan=${JSON.stringify(plan)};
        const variants={
          plan:plan=>({toolName:'ExitPlanMode',reason:'Permission required to use ExitPlanMode',input:{plan,planFilePath:planPath},planContent:plan,planFilePath:planPath}),
          inputOnly:plan=>({toolName:'ExitPlanMode',input:{plan,planFilePath:planPath}}),
          contentOnly:plan=>({toolName:'ExitPlanMode',input:{},planContent:plan}),
          blank:()=>({toolName:'ExitPlanMode',input:{plan:' \n\t '}}),
          missing:()=>({toolName:'ExitPlanMode'}),
          huge:plan=>{const text=plan+('\n\n'+plan).repeat(520);return {toolName:'ExitPlanMode',input:{plan:text,planFilePath:planPath},planContent:text,planFilePath:planPath};},
          // Two different copies: Core executes the input's, so neither may be approved.
          conflict:plan=>({toolName:'ExitPlanMode',input:{plan,planFilePath:planPath},planContent:'# Another plan\n\n- delete the backups\n',planFilePath:planPath}),
          question:()=>({toolName:'AskUserQuestion',input:{questions:[{question:'Which format?',header:'Format',options:[{label:'Text'},{label:'JSON'},{label:'YAML'}]}]}}),
          links:()=>({toolName:'ExitPlanMode',input:{plan:[
            '# Plan with links','',
            'Read the [API docs](https://docs.example.com/api) before starting.','',
            '![architecture](https://img.example.com/arch.png)','',
            '<a href="https://evil.example.com/raw">raw html link</a> <img src="https://img.example.com/raw.png">','',
            'Also see https://bare.example.com/page for details.',
          ].join('\n')}}),
          // Within the formatted cap: each [ used to rescan the rest of the plan.
          hostile:()=>({toolName:'ExitPlanMode',input:{plan:'# Hostile\n\n'+'['.repeat(29000)}}),
        };
        const reset=variant=>{
          generation++;responses=[];
          current={pendingId:'plan-'+generation,sessionId:'fixture-session',requestId:'request-'+generation,permissions:['tool.use'],...variants[variant](window.fixturePlan)};
          const started=performance.now();
          flushSync(()=>root.render(<>
            <div className="composer fixture-composer"><textarea id="draft" aria-label="Draft"/><div id="editable" contentEditable suppressContentEditableWarning tabIndex={0} aria-label="Editable draft"/><button id="elsewhere" type="button">Elsewhere</button></div>
            <PermissionDialog key={generation} permission={current} onRespond={(pendingId,decision)=>responses.push({pendingId,decision})}/>
          </>));
          document.querySelector('.perm-sheet')?.getBoundingClientRect();
          renderMs=performance.now()-started;
          document.getElementById('draft').value='';document.getElementById('editable').textContent='';
          document.activeElement?.blur();
        };
        const rect=node=>{if(!node)return null;const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,right:r.right,bottom:r.bottom};};
        const rgba=value=>{const channels=value.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];return [channels[0]??0,channels[1]??0,channels[2]??0,channels[3]??1];};
        const blend=(front,back)=>[0,1,2].map(index=>front[index]*front[3]+back[index]*(1-front[3]));
        const background=node=>{let color=[255,255,255];const ancestors=[];for(let n=node;n;n=n.parentElement)ancestors.unshift(n);for(const ancestor of ancestors)color=blend(rgba(getComputedStyle(ancestor).backgroundColor),color);return color;};
        const luminance=color=>color.map(value=>{value/=255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
        const contrast=node=>{
          const bg=background(node),fg=rgba(getComputedStyle(node).color);let opacity=1;
          for(let n=node;n;n=n.parentElement)opacity*=Number(getComputedStyle(n).opacity);
          fg[3]*=opacity;const a=luminance(bg),b=luminance(blend(fg,bg));return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        };
        // Visible means on screen, inside the window, and the topmost thing at its centre.
        const visible=node=>{
          const r=node.getBoundingClientRect();
          if(r.width<=0||r.height<=0||r.top<0||r.left<0||r.bottom>innerHeight+0.5||r.right>innerWidth+0.5)return false;
          const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
          return hit===node||node.contains(hit);
        };
        const readable=(scope,skip)=>{
          const texts=[];if(!scope)return texts;
          const walker=document.createTreeWalker(scope,NodeFilter.SHOW_TEXT);let text;
          while((text=walker.nextNode())&&texts.length<400){
            const node=text.parentElement;
            if(!text.textContent.trim()||(skip&&node.closest(skip)))continue;
            texts.push({text:text.textContent.trim().slice(0,60),contrast:contrast(node)});
          }
          return texts;
        };
        const snapshot=()=>{
          const sheet=document.querySelector('.perm-sheet');
          const body=sheet?.querySelector('.plan-sheet-body')??null;
          const md=body?.querySelector('.md')??null;
          const heading=sheet?.querySelector('.perm-sheet-target')??null;
          const file=sheet?.querySelector('.plan-sheet-file')??null;
          const lastItem=md?[...md.querySelectorAll('li')].at(-1)??null:null;
          const choices=[...(sheet?.querySelectorAll('.perm-choice')??[])];
          const bodyStyle=body?getComputedStyle(body):null;
          return {
            viewport:{width:innerWidth,height:innerHeight},
            sheet:rect(sheet),composer:rect(document.querySelector('.composer')),
            role:sheet?.getAttribute('role')??null,
            heading:heading?.textContent??null,
            headingLinked:!!heading?.id&&sheet?.getAttribute('aria-labelledby')===heading.id,
            file:file?{text:file.textContent,title:file.getAttribute('title'),contrast:contrast(file)}:null,
            body:body?{rect:rect(body),scrollHeight:body.scrollHeight,clientHeight:body.clientHeight,scrollTop:body.scrollTop,
              overflowY:bodyStyle.overflowY,role:body.getAttribute('role'),label:body.getAttribute('aria-label'),tabIndex:body.tabIndex,
              textLength:body.textContent.length,text:body.textContent.slice(0,20000)}:null,
            markdown:md?{h1:[...md.querySelectorAll('h1')].map(node=>node.textContent),h2:[...md.querySelectorAll('h2')].map(node=>node.textContent),
              h3:md.querySelectorAll('h3').length,pre:md.querySelectorAll('pre').length,li:md.querySelectorAll('li').length,
              table:md.querySelectorAll('table').length,inlineCode:md.querySelectorAll('code.inline').length,blockquote:md.querySelectorAll('blockquote').length,
              strong:md.querySelectorAll('strong').length}:null,
            lastItem:lastItem?{text:lastItem.textContent,rect:rect(lastItem)}:null,
            notes:[...(sheet?.querySelectorAll('.plan-sheet-note')??[])].map(node=>({text:node.textContent,contrast:contrast(node)})),
            plainLength:body?.querySelector('.plan-sheet-plain')?.textContent.length??0,
            choices:choices.map(choice=>({label:choice.querySelector('.perm-choice-label')?.textContent??null,visible:visible(choice),rect:rect(choice)})),
            overflow:{document:document.documentElement.scrollWidth<=innerWidth,sheet:!sheet||sheet.scrollWidth<=sheet.clientWidth,body:!body||body.scrollWidth<=body.clientWidth},
            texts:readable(body,'pre, .code-block'),
            approveDisabled:choices[0]?.disabled??null,
            focused:document.activeElement?.querySelector?.('.perm-choice-label')?.textContent??document.activeElement?.id??document.activeElement?.tagName??null,
            draft:document.getElementById('draft').value,editable:document.getElementById('editable').textContent,
            anchors:body?body.querySelectorAll('a').length:null,images:body?body.querySelectorAll('img').length:null,
            renderMs,pendingId:current.pendingId,responses:JSON.parse(JSON.stringify(responses)),
          };
        };
        window.planFixture={reset,snapshot,
          scrollPlanToEnd:()=>{const body=document.querySelector('.plan-sheet-body');if(body)body.scrollTop=body.scrollHeight;},
          focusPlan:()=>{const body=document.querySelector('.plan-sheet-body');if(!body)return false;body.focus();return document.activeElement===body;},
          focus:selector=>{const node=document.querySelector(selector);if(!node)return false;node.focus();return document.activeElement===node;},
          focusChoice:index=>{const node=document.querySelectorAll('.perm-sheet .perm-choice')[index];if(!node)return false;node.focus();return document.activeElement===node;},
          point:selector=>{const node=document.querySelector(selector);if(!node)return null;const r=node.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};},
          pointOfText:text=>{const walker=document.createTreeWalker(document.querySelector('.plan-sheet-body')??document.body,NodeFilter.SHOW_TEXT);let node;while((node=walker.nextNode())){const at=node.textContent.indexOf(text);if(at<0)continue;const range=document.createRange();range.setStart(node,at);range.setEnd(node,at+text.length);const r=range.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};}return null;},
          frames:async()=>{await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));return snapshot();},
        };
      `, resolveDir: repo, sourcefile: "plan-approval-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture-composer{position:fixed;left:0;right:0;bottom:16px;height:80px;margin:0;padding:0}.fixture-composer textarea{width:100px;height:30px;font-size:14px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.PLAN_APPROVAL_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        // A link in an approval preview must not open anything.
        const opened=[],navigations=[];
        win.webContents.setWindowOpenHandler(({url})=>{opened.push(url);return {action:'deny'};});
        win.webContents.on('will-navigate',(event,url)=>{navigations.push(url);event.preventDefault();});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.planFixture.frames();');
        const reset=async variant=>{win.webContents.sendInputEvent({type:'mouseMove',x:0,y:0});await js('window.planFixture.reset('+JSON.stringify(variant)+');');await wait(250);return snapshot();};
        const key=async code=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code});if(code==='Enter'||code.length===1)win.webContents.sendInputEvent({type:'char',keyCode:code==='Enter'?'\r':code});win.webContents.sendInputEvent({type:'keyUp',keyCode:code});await wait(120);return snapshot();};
        const clickAt=async point=>{if(!point)throw Error('Nothing to click');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(200);return snapshot();};
        const click=async selector=>clickAt(await js('return window.planFixture.point('+JSON.stringify(selector)+');'));
        const clickText=async text=>clickAt(await js('return window.planFixture.pointOfText('+JSON.stringify(text)+');'));
        const capture=async name=>{if(!process.env.PLAN_APPROVAL_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty plan capture');await fs.writeFile(path.join(process.env.PLAN_APPROVAL_CAPTURES,name+'.png'),image.toPNG());};
        try{
          await win.loadFile(process.env.PLAN_APPROVAL_HTML);
          const appearances=[];
          for(const [width,height] of [[900,650],[360,650],[900,420]]){
            win.setContentSize(width,height);
            for(const [themeName,theme] of [['dark','theme-dark'],['light',''],['glass-dark','theme-dark theme-glass'],['glass-light','theme-glass']]){
              await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
              const top=await reset('plan');await capture(themeName+'-'+width+'x'+height);
              await js('window.planFixture.scrollPlanToEnd();');await wait(60);
              const end=await snapshot();await capture(themeName+'-'+width+'x'+height+'-end');
              appearances.push({themeName,top,end});
            }
          }
          win.setContentSize(900,650);
          await js('document.documentElement.className="theme-dark platform-mac";');
          // Native zoom, as the app applies it (webFrame.setZoomFactor, at most 1.4).
          win.webContents.setZoomFactor(1.4);await wait(150);
          const nativeZoomed=await reset('plan');await capture('native-zoom');
          win.webContents.setZoomFactor(1);await wait(150);
          // CSS zoom on the root, as the browser preview applies it.
          await js('document.documentElement.style.zoom=String(18/14);');
          const cssZoomed=await reset('plan');await capture('css-zoom');
          await js('document.documentElement.style.zoom="";');
          const variants={};
          for(const variant of ['inputOnly','contentOnly','conflict','blank','missing'])variants[variant]=await reset(variant);
          await capture('missing');
          // Without exactly one plan, neither a click nor 1 approves; 2 still revises.
          const blocked={};
          for(const variant of ['contentOnly','conflict','blank','missing']){
            const state=await reset(variant);if(variant==='conflict')await capture('conflict');
            const clicked=await click('.perm-sheet .perm-choice');const one=await key('1');const two=await key('2');
            blocked[variant]={state,clicked,one,two};
          }
          const huge=await reset('huge');await capture('huge');
          await js('window.planFixture.scrollPlanToEnd();');await wait(60);
          const hugeEnd=await snapshot();await capture('huge-end');
          const hugeKeyed=await key('1');
          await reset('plan');const focused=await js('return window.planFixture.focusPlan();');
          const enterInPlan=await key('Enter');const digitInPlan=await key('2');
          await reset('plan');const approved=await key('1');
          await reset('plan');const revised=await key('2');
          // Tab onto "No, keep planning", then Enter: the focused control answers.
          await reset('plan');await js('return window.planFixture.focusChoice(0);');
          const tabbed=await key('Tab');const tabEnter=await key('Enter');
          // Typing in the composer is typing, in a textarea and in a contenteditable.
          await reset('plan');await js('return window.planFixture.focus("#draft");');
          const composerOne=await key('1');const composerEnter=await key('Enter');
          await reset('plan');await js('return window.planFixture.focus("#editable");');
          const editableOne=await key('1');
          // A digit pressed while another control has focus belongs to that control.
          await reset('plan');await js('return window.planFixture.focus("#elsewhere");');
          const elsewhereOne=await key('1');
          await reset('question');await js('return window.planFixture.focus("#elsewhere");');
          const questionElsewhere=await key('2');
          // The same holds for a question sheet.
          await reset('question');await js('return window.planFixture.focus("#draft");');
          const questionComposer=await key('2');
          await reset('question');await js('return window.planFixture.focusChoice(1);');
          const questionEnter=await key('Enter');
          // Links in the plan are text: clicking them opens nothing.
          const links=await reset('links');await capture('links');
          const linkClicked=await clickText('API docs');const imageClicked=await clickText('architecture');
          const hostile=await reset('hostile');
          const result={appearances,zoomed:{native:nativeZoomed,css:cssZoomed},variants,blocked,huge,hugeEnd,hugeKeyed,focused,enterInPlan,digitInPlan,approved,revised,
            tabbed,tabEnter,composerOne,composerEnter,editableOne,elsewhereOne,questionElsewhere,questionComposer,questionEnter,links,linkClicked,imageClicked,hostile,opened,navigations,network,errors};
          await new Promise(resolve=>process.stdout.write('PLAN_APPROVAL_RESULT:'+JSON.stringify(result)+'\n',resolve));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PLAN_APPROVAL_PROFILE: profile,
          PLAN_APPROVAL_HTML: html, PLAN_APPROVAL_CAPTURES: captures },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Plan approval harness timed out: " + stderr)); }, 120_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Plan approval harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("PLAN_APPROVAL_RESULT:"));
    if (!line) throw Error("Missing plan approval harness result: " + output);
    const result = JSON.parse(line.slice("PLAN_APPROVAL_RESULT:".length));
    if (captures) {
      await writeFile(join(captures, "metrics.json"), JSON.stringify(result, null, 2));
      console.log("Plan approval screenshots: " + captures);
    }

    type Choice = { label: string; visible: boolean };
    const choicesVisible = (state: { choices: Choice[] }, where: string): void => {
      expect(state.choices.map(choice => choice.label), where).toEqual(["Yes, implement this plan", "No, keep planning"]);
      for (const choice of state.choices) expect(choice.visible, `${where}: ${choice.label}`).toBe(true);
    };

    for (const { themeName, top, end } of result.appearances) {
      const where = `${themeName} at ${top.viewport.width}x${top.viewport.height}`;
      // The plan is on the sheet, rendered as markdown, not as raw text.
      expect(top.body, `${where}: the sheet shows no plan`).not.toBeNull();
      expect(top.heading, where).toBe("Implement this plan?");
      expect(top.role, where).toBe("dialog");
      expect(top.headingLinked, where).toBe(true);
      expect(top.body).toMatchObject({ role: "region", label: "Plan", tabIndex: 0 });
      expect(top.markdown, where).toMatchObject({ h1: ["Plan: GET /notes/search with pagination"], pre: 3, table: 1, blockquote: 1 });
      expect(top.markdown.h2, where).toEqual(["Context", "Design", "What could break in the existing tests", "Files touched", "Verification", "Rollback", "Open questions", "Out of scope"]);
      expect(top.markdown.h3, where).toBe(3);
      expect(top.markdown.li, where).toBeGreaterThanOrEqual(20);
      expect(top.markdown.inlineCode, where).toBeGreaterThanOrEqual(30);
      expect(top.markdown.strong, where).toBe(4);
      expect(top.body.text, where).toContain("Decisions confirmed with the user:");
      expect(top.body.text, where).not.toContain("## Context");
      expect(top.body.text, where).not.toContain("```");
      expect(top.notes, where).toEqual([]);
      // Where Core saved it: the file name on the sheet, the full path on hover.
      expect(top.file, where).toMatchObject({ text: "harbor-engine-c43c1bf4.md", title: planPath });
      expect(top.file.contrast, where).toBeGreaterThanOrEqual(4.5);
      // A long plan scrolls inside a bounded region; the decisions never scroll away.
      expect(top.body.overflowY, where).toBe("auto");
      expect(top.body.scrollHeight, where).toBeGreaterThan(top.body.clientHeight);
      expect(top.body.rect.height, where).toBeLessThanOrEqual(Math.min(top.viewport.height * 0.52, 560) + 1);
      expect(top.body.rect.height, where).toBeGreaterThanOrEqual(Math.min(120, top.viewport.height * 0.25));
      expect(top.sheet.y, where).toBeGreaterThanOrEqual(0);
      expect(top.sheet.bottom, where).toBeLessThanOrEqual(top.composer.y + 0.5);
      choicesVisible(top, where);
      for (const state of [top, end]) {
        expect(state.overflow, where).toEqual({ document: true, sheet: true, body: true });
        expect(state.responses, where).toEqual([]);
        expect(state.texts.length, where).toBeGreaterThan(20);
        for (const text of state.texts) expect(text.contrast, `${where}: ${text.text}`).toBeGreaterThanOrEqual(4.5);
      }
      // Scrolled to the end, the last line of the plan is readable and the choices stay put.
      expect(end.body.scrollTop, where).toBeGreaterThan(0);
      expect(end.lastItem.text, where).toContain("Rate limiting for the new route");
      expect(end.lastItem.rect.bottom, where).toBeLessThanOrEqual(end.body.rect.bottom + 1);
      expect(end.lastItem.rect.y, where).toBeGreaterThanOrEqual(end.body.rect.y - 1);
      expect(end.choices.map((choice: { rect: unknown }) => choice.rect), where).toEqual(top.choices.map((choice: { rect: unknown }) => choice.rect));
      choicesVisible(end, where);
    }

    for (const [zoom, state] of Object.entries(result.zoomed) as [string, typeof result.zoomed.native][]) {
      expect(state.markdown.h1, zoom).toEqual(["Plan: GET /notes/search with pagination"]);
      expect(state.sheet.y, zoom).toBeGreaterThanOrEqual(0);
      expect(state.body.rect.height, zoom).toBeLessThanOrEqual(state.viewport.height * 0.52 + 1);
      expect(state.overflow, zoom).toEqual({ document: true, sheet: true, body: true });
      choicesVisible(state, `${zoom} zoom`);
    }
    // Native zoom shrinks the viewport in CSS pixels; the sheet follows it.
    expect(result.zoomed.native.viewport.height).toBeLessThan(470);

    const revise = { behavior: "allow", scope: "once", exitPlan: { action: "revise" } };
    const approve = { behavior: "allow", scope: "once", exitPlan: { action: "approve" } };
    const noPlan = "This request did not include a plan, so there is nothing to approve.";
    const twoPlans = "This request carries two different versions of the plan, so it cannot be approved. Keep planning to get one plan.";

    // The tool input's plan is the one Core executes, and the one shown.
    expect(result.variants.inputOnly.markdown?.h1).toEqual(["Plan: GET /notes/search with pagination"]);
    expect(result.variants.inputOnly.notes).toEqual([]);
    expect(result.variants.inputOnly.approveDisabled).toBe(false);
    expect(result.variants.inputOnly.file.text).toBe("harbor-engine-c43c1bf4.md");
    choicesVisible(result.variants.inputOnly, "inputOnly");
    for (const { themeName, top } of result.appearances) expect(top.approveDisabled, themeName).toBe(false);

    // No plan, or two plans: a plain note, nothing shown in place of the plan,
    // and no way to approve. Revising still works.
    for (const [variant, note] of [["contentOnly", twoPlans], ["conflict", twoPlans], ["blank", noPlan], ["missing", noPlan]] as const) {
      const state = result.variants[variant];
      expect(state.markdown, variant).toBeNull();
      expect(state.notes.map((entry: { text: string }) => entry.text), variant).toEqual([note]);
      expect(state.notes[0].contrast, variant).toBeGreaterThanOrEqual(4.5);
      expect(state.body.text, variant).not.toContain("delete the backups");
      expect(state.body.text, variant).not.toContain("Plan: GET /notes/search");
      expect(state.approveDisabled, variant).toBe(true);
      choicesVisible(state, variant);
      const { clicked, one, two } = result.blocked[variant];
      expect(clicked.responses, `${variant}: click`).toEqual([]);
      expect(one.responses, `${variant}: 1`).toEqual([]);
      expect(two.responses, `${variant}: 2`).toEqual([{ pendingId: two.pendingId, decision: revise }]);
    }

    // A plan of three million characters renders a bounded part, says so, and cannot be approved.
    const hugeLength = plan.length + (plan.length + 2) * 520;
    expect(result.huge.renderMs).toBeLessThan(3_000);
    expect(result.huge.markdown.h1.length).toBeGreaterThanOrEqual(1);
    expect(result.huge.plainLength).toBeGreaterThan(100_000);
    expect(result.huge.body.textLength).toBeLessThan(320_000);
    expect(result.huge.notes).toHaveLength(2);
    expect(result.huge.notes[0].text).toBe("The rest of the plan is shown as plain text.");
    expect(result.huge.notes[1].text).toMatch(new RegExp(`^Showing the first [\\d,]+ of ${hugeLength.toLocaleString("en-US")} characters\\. The full plan is in harbor-engine-c43c1bf4\\.md\\. A plan this long cannot be approved here\\. Keep planning to get a shorter one\\.$`));
    for (const note of result.huge.notes) expect(note.contrast).toBeGreaterThanOrEqual(4.5);
    choicesVisible(result.huge, "huge");
    choicesVisible(result.hugeEnd, "huge scrolled");
    expect(result.huge.approveDisabled).toBe(true);
    expect(result.hugeKeyed.responses).toEqual([]);

    // Hostile markdown inside the formatted cap renders without stalling.
    expect(result.hostile.renderMs).toBeLessThan(400);
    expect(result.hostile.body.textLength).toBeGreaterThanOrEqual(29_000);

    // Keys: the numbered shortcuts answer; Enter answers only as the focused control.
    expect(result.focused).toBe(true);
    expect(result.enterInPlan.responses).toEqual([]);
    expect(result.digitInPlan.responses).toEqual([{ pendingId: result.digitInPlan.pendingId, decision: revise }]);
    expect(result.approved.responses).toEqual([{ pendingId: result.approved.pendingId, decision: approve }]);
    expect(result.revised.responses).toEqual([{ pendingId: result.revised.pendingId, decision: revise }]);
    // Tab onto "No, keep planning" and Enter keeps planning. It used to approve.
    expect(result.tabbed.focused).toBe("No, keep planning");
    expect(result.tabbed.responses).toEqual([]);
    expect(result.tabEnter.responses).toEqual([{ pendingId: result.tabEnter.pendingId, decision: revise }]);
    // A digit or Enter typed into the composer is text. It used to approve.
    expect(result.composerOne.responses).toEqual([]);
    expect(result.composerOne.draft).toBe("1");
    expect(result.composerEnter.responses).toEqual([]);
    expect(result.editableOne.responses).toEqual([]);
    expect(result.editableOne.editable).toContain("1");
    expect(result.elsewhereOne.responses).toEqual([]);
    expect(result.questionElsewhere.responses).toEqual([]);
    // Question sheets: typing in the composer does not answer, and Enter picks the focused option.
    expect(result.questionComposer.responses).toEqual([]);
    expect(result.questionComposer.draft).toBe("2");
    expect(result.questionEnter.responses).toEqual([{ pendingId: result.questionEnter.pendingId, decision: {
      behavior: "allow", scope: "once", askUserQuestionInput: {
        questions: [{ question: "Which format?", header: "Format", options: [{ label: "Text" }, { label: "JSON" }, { label: "YAML" }] }],
        answers: { "Which format?": "JSON" },
      },
    } }]);

    // Links, images and raw HTML in a plan are inert text: nothing opens, nothing loads.
    expect(result.links.anchors).toBe(0);
    expect(result.links.images).toBe(0);
    expect(result.links.body.text).toContain("API docs");
    expect(result.links.body.text).toContain("https://docs.example.com/api");
    expect(result.links.body.text).toContain('<a href="https://evil.example.com/raw">raw html link</a>');
    expect(result.linkClicked.responses).toEqual([]);
    expect(result.imageClicked.responses).toEqual([]);
    expect(result.opened).toEqual([]);
    expect(result.navigations).toEqual([]);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 150_000);
