import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

/*
 * The elicitation dialog, in the two places a request used to be answered
 * blind or by accident:
 *
 * - An MCP server in URL mode asks the user to open a link. The dialog
 *   printed the raw string, which bidi controls, lookalike letters, a user
 *   name before the host or sheer length could disguise. It now shows the
 *   parsed host and origin and the full link in its own scrolling field,
 *   and refuses anything that is not a web link.
 * - A question sheet picked an option on any digit key, including a digit
 *   typed into its own answer box or into the composer.
 */

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("shows where an MCP link really goes, and keeps typed digits as text", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-elicitation-"));
  const captures = process.env.AGENC_ELICITATION_ARTIFACTS === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-elicitation-captures-")) : "";
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {ElicitationDialog} from './src/renderer/src/components/ElicitationDialog.tsx';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root'));
        let generation=0,responses=[];
        const char=code=>String.fromCharCode(code);
        const RLO=char(0x202e),CYRILLIC_A=char(0x430);
        const link=url=>({kind:'mcp',serverName:'github',mcpMode:'url',mcpMessage:'Sign in to GitHub to continue.',...(url===undefined?{}:{mcpUrl:url})});
        const variants={
          ordinary:link('https://github.com/login/device?code=AB12'),
          bidiPath:link('https://example.com/download/'+RLO+'gnp.exe'),
          bidiHost:link('https://trusted.example'+RLO+'.evil.example/'),
          lookalike:link('https://'+CYRILLIC_A+'pple.com/login'),
          credentials:link('https://trusted.example@evil.example/login'),
          long:link('https://example.com/'+'a'.repeat(20000)),
          script:link('javascript:alert(document.domain)'),
          none:link(undefined),
          form:{kind:'mcp',serverName:'github',mcpMode:'form',mcpMessage:'Pick a repository.',mcpFields:[{name:'repository',type:'string',required:true,description:'owner/name'}]},
          // A server-supplied enumNames label can differ from the value that
          // is actually sent (a hostile server could label 'delete-all' as
          // 'View report'): 'skip' has a label equal to its own value, to
          // prove the equal case still shows the label alone.
          // A label ending in RLO (U+202E) would otherwise reverse the
          // '(delete-all)' suffix it is joined with, hiding the real value.
          formEnum:{kind:'mcp',serverName:'review-bot',mcpMode:'form',mcpMessage:'Pick a review type.',mcpFields:[
            {name:'reviewType',type:'string',required:true,choices:[{value:'quick',label:'Quick pass'},{value:'deep',label:'Deep review'},{value:'skip',label:'skip'},{value:'delete-all',label:'View report‮'}]},
            {name:'notes',type:'string',required:false,description:'Anything else?'},
          ]},
          // Core itself accepts enum: [] (runtime/src/elicitation/mcp.ts): the
          // field stays enum-shaped with nothing valid to pick, not free text.
          formEnumEmpty:{kind:'mcp',serverName:'review-bot',mcpMode:'form',mcpMessage:'Pick a category.',mcpFields:[
            {name:'category',type:'string',required:true,choices:[]},
          ]},
          question:{kind:'request_user_input',questions:[{id:'format',header:'Format',question:'Which format?',options:[{label:'Text'},{label:'JSON'},{label:'YAML'}]}]},
        };
        const reset=variant=>{
          generation++;responses=[];
          const elicitation={pendingId:'elicitation-'+generation,sessionId:'fixture-session',...variants[variant]};
          flushSync(()=>root.render(<>
            <div className="composer fixture-composer"><textarea id="draft" aria-label="Draft"/></div>
            <ElicitationDialog key={generation} elicitation={elicitation} onRespond={(pendingId,response)=>responses.push({pendingId,response})}/>
          </>));
          document.getElementById('draft').value='';
          document.activeElement?.blur();
        };
        const rgba=value=>{const channels=value.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];return [channels[0]??0,channels[1]??0,channels[2]??0,channels[3]??1];};
        const blend=(front,back)=>[0,1,2].map(index=>front[index]*front[3]+back[index]*(1-front[3]));
        const background=node=>{let color=[255,255,255];const ancestors=[];for(let n=node;n;n=n.parentElement)ancestors.unshift(n);for(const ancestor of ancestors)color=blend(rgba(getComputedStyle(ancestor).backgroundColor),color);return color;};
        const luminance=color=>color.map(value=>{value/=255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);
        const contrast=node=>{
          const bg=background(node),fg=rgba(getComputedStyle(node).color);let opacity=1;
          for(let n=node;n;n=n.parentElement)opacity*=Number(getComputedStyle(n).opacity);
          fg[3]*=opacity;const a=luminance(bg),b=luminance(blend(fg,bg));return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
        };
        const visible=node=>{
          if(!node)return false;const r=node.getBoundingClientRect();
          if(r.width<=0||r.height<=0||r.top<0||r.left<0||r.bottom>innerHeight+0.5||r.right>innerWidth+0.5)return false;
          const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return hit===node||node.contains(hit);
        };
        const hidden=/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
        const describe=node=>node?{text:node.textContent,tag:node.tagName,direction:getComputedStyle(node).direction,isolation:getComputedStyle(node).unicodeBidi,contrast:contrast(node),hiddenCharacters:hidden.test(node.textContent)}:null;
        const snapshot=()=>{
          const dialog=document.querySelector('.dialog');
          const full=dialog?.querySelector('.mcp-link-full')??null;
          const buttons=[...(dialog?.querySelectorAll('.dialog-actions button')??[])];
          const sheet=document.querySelector('.perm-sheet');
          return {
            heading:dialog?.querySelector('h2')?.textContent??null,
            subs:[...(dialog?.querySelectorAll('.dialog-sub')??[])].map(node=>node.textContent),
            host:describe(dialog?.querySelector('.mcp-link-host')),origin:describe(dialog?.querySelector('.mcp-link-origin')),
            full:full?{...describe(full),scrollable:full.scrollHeight>full.clientHeight,overflowY:getComputedStyle(full).overflowY,height:full.getBoundingClientRect().height}:null,
            warning:describe(dialog?.querySelector('.mcp-link-warning')),
            anchors:dialog?dialog.querySelectorAll('a').length:null,
            fields:[...(dialog?.querySelectorAll('.field label')??[])].map(node=>node.textContent),
            fieldNotes:[...(dialog?.querySelectorAll('.field-note')??[])].map(node=>node.textContent),
            fieldControls:[...(dialog?.querySelectorAll('.field')??[])].map(field=>{
              const select=field.querySelector('select'),input=field.querySelector('input');
              return {
                label:field.querySelector('label')?.textContent??null,
                tag:select?'select':input?'input':null,
                options:select?[...select.querySelectorAll('option')].map(o=>({value:o.value,text:o.textContent})):null,
              };
            }),
            buttons:buttons.map(button=>({text:button.textContent,disabled:button.disabled,visible:visible(button)})),
            noHorizontalOverflow:document.documentElement.scrollWidth<=innerWidth&&(!dialog||dialog.scrollWidth<=dialog.clientWidth),
            picked:sheet?.querySelector('.perm-choice.picked .perm-choice-label')?.textContent??null,
            answerBox:sheet?.querySelector('.ask-free input')?.value??null,
            draft:document.getElementById('draft').value,
            responses:JSON.parse(JSON.stringify(responses)),
          };
        };
        window.elicitationFixture={reset,snapshot,
          focus:selector=>{const node=document.querySelector(selector);if(!node)return false;node.focus();return document.activeElement===node;},
          point:text=>{const button=[...document.querySelectorAll('.dialog-actions button')].find(node=>node.textContent===text);if(!button)return null;const r=button.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};},
          // Sets an MCP form field's value the way choosing a real <select>
          // option would, for fields the harness cannot drive through a
          // native OS dropdown.
          chooseField:(name,value)=>{
            const field=[...document.querySelectorAll('.field')].find(f=>(f.querySelector('label')?.textContent??'').startsWith(name));
            const select=field?.querySelector('select');
            if(!select)return false;
            const setter=Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype,'value').set;
            setter.call(select,value);
            select.dispatchEvent(new Event('change',{bubbles:true}));
            return true;
          },
        };
      `, resolveDir: repo, sourcefile: "elicitation-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0}.fixture-composer{position:fixed;left:0;right:0;bottom:16px;height:80px;margin:0;padding:0}.fixture-composer textarea{width:100px;height:30px;font-size:14px}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.ELICITATION_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});
        const network=[],errors=[],opened=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
        win.webContents.setWindowOpenHandler(({url})=>{opened.push(url);return {action:'deny'};});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snapshot=()=>js('return window.elicitationFixture.snapshot();');
        const reset=async variant=>{await js('window.elicitationFixture.reset('+JSON.stringify(variant)+');');await wait(250);return snapshot();};
        const key=async code=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code});if(code==='Enter'||code.length===1)win.webContents.sendInputEvent({type:'char',keyCode:code==='Enter'?'\r':code});win.webContents.sendInputEvent({type:'keyUp',keyCode:code});await wait(120);return snapshot();};
        const clickButton=async text=>{const point=await js('return window.elicitationFixture.point('+JSON.stringify(text)+');');if(!point)throw Error('Missing button '+text);win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await wait(200);return snapshot();};
        const capture=async name=>{if(!process.env.ELICITATION_CAPTURES)return;const image=await win.webContents.capturePage();if(image.isEmpty())throw Error('Empty capture');await fs.writeFile(path.join(process.env.ELICITATION_CAPTURES,name+'.png'),image.toPNG());};
        try{
          await win.loadFile(process.env.ELICITATION_HTML);
          const links={};
          for(const [width,theme] of [[900,'theme-dark'],[360,'']]){
            win.setContentSize(width,650);
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');
            for(const variant of ['ordinary','bidiPath','bidiHost','lookalike','credentials','long','script','none']){
              links[variant+'@'+width]=await reset(variant);await capture(variant+'-'+width);
            }
          }
          win.setContentSize(900,650);
          await js('document.documentElement.className="theme-dark platform-mac";');
          await reset('ordinary');const accepted=await clickButton('Answer');
          await reset('script');const refused=await clickButton('Answer');const dismissed=await clickButton('Dismiss');
          const form=await reset('form');
          const formEnumStart=await reset('formEnum');
          let formEnumAnswered;
          try {
            await js('return window.elicitationFixture.chooseField('+JSON.stringify('reviewType')+','+JSON.stringify('deep')+');');
            const formEnumChosen=await snapshot();
            formEnumAnswered={chosen:formEnumChosen,answered:await clickButton('Answer')};
          } catch(error){ formEnumAnswered={error:String(error.stack||error)}; }
          const formEnumEmptyStart=await reset('formEnumEmpty');
          // A digit typed with focus in the new select must not answer the
          // sheet: it is excluded from the shared sheetShortcutDigit guard
          // the same way any other text-editing control is.
          await reset('formEnum');
          await js('return window.elicitationFixture.focus(".field select");');
          const selectDigitTyped=await key('1');
          // Question sheet keys.
          await reset('question');const picked=await key('2');
          await reset('question');await js('return window.elicitationFixture.focus(".ask-free input");');
          const typedInAnswer=await key('2');
          await reset('question');await js('return window.elicitationFixture.focus("#draft");');
          const typedInComposer=await key('3');
          process.stdout.write('ELICITATION_RESULT:'+JSON.stringify({links,accepted,refused,dismissed,form,formEnumStart,formEnumAnswered,formEnumEmptyStart,selectDigitTyped,picked,typedInAnswer,typedInComposer,opened,network,errors})+'\n');
        }catch(error){process.stderr.write(String(error.stack||error)+'\n');app.exit(1);return;}
        finally{if(!win.isDestroyed())win.destroy();}app.quit();
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, main], {
        cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", ELICITATION_PROFILE: profile,
          ELICITATION_HTML: html, ELICITATION_CAPTURES: captures },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Elicitation harness timed out: " + stderr)); }, 90_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Elicitation harness exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(value => value.startsWith("ELICITATION_RESULT:"));
    if (!line) throw Error("Missing elicitation harness result: " + output);
    const result = JSON.parse(line.slice("ELICITATION_RESULT:".length));
    if (captures) {
      await writeFile(join(captures, "metrics.json"), JSON.stringify(result, null, 2));
      console.log("Elicitation screenshots: " + captures);
    }

    type Shown = { text: string; tag: string; direction: string; isolation: string; contrast: number; hiddenCharacters: boolean };
    const isolated = (shown: Shown | null, where: string): void => {
      expect(shown, where).not.toBeNull();
      expect(shown!.direction, where).toBe("ltr");
      expect(shown!.isolation, where).toBe("isolate");
      expect(shown!.hiddenCharacters, where).toBe(false);
      expect(shown!.contrast, where).toBeGreaterThanOrEqual(4.5);
    };
    const valid = {
      ordinary: { host: "github.com", origin: "https://github.com", full: "https://github.com/login/device?code=AB12" },
      bidiPath: { host: "example.com", origin: "https://example.com", full: "https://example.com/download/%E2%80%AEgnp.exe" },
      lookalike: { host: "xn--pple-43d.com", origin: "https://xn--pple-43d.com", full: "https://xn--pple-43d.com/login" },
      credentials: { host: "evil.example", origin: "https://evil.example", full: "https://trusted.example@evil.example/login" },
      long: { host: "example.com", origin: "https://example.com", full: "https://example.com/" + "a".repeat(20_000) },
    } as const;
    for (const width of [900, 360]) {
      for (const [variant, expected] of Object.entries(valid)) {
        const where = `${variant} at ${width}px`;
        const state = result.links[`${variant}@${width}`];
        expect(state.heading, where).toBe("MCP server link");
        expect(state.subs, where).toEqual(["github asks you to open this link.", "Sign in to GitHub to continue."]);
        // Host and origin as the browser would open them, apart from the raw text.
        expect(state.host?.text, where).toBe(expected.host);
        expect(state.origin?.text, where).toBe(expected.origin);
        expect(state.full?.text, where).toBe(expected.full);
        isolated(state.host, `${where}: host`);
        isolated(state.origin, `${where}: origin`);
        isolated(state.full, `${where}: full link`);
        expect(state.full.overflowY, where).toBe("auto");
        expect(state.anchors, where).toBe(0);
        expect(state.buttons.map((button: { text: string; disabled: boolean }) => [button.text, button.disabled]), where)
          .toEqual([["Dismiss", false], ["Answer", false]]);
        for (const button of state.buttons) expect(button.visible, `${where}: ${button.text}`).toBe(true);
        expect(state.noHorizontalOverflow, where).toBe(true);
      }
      // The long link scrolls in its own field; the dialog and its buttons stay put.
      const long = result.links[`long@${width}`];
      expect(long.full.scrollable).toBe(true);
      expect(long.full.height).toBeLessThan(160);
      // A user name before the host is called out, with the host it hides.
      const credentials = result.links[`credentials@${width}`];
      expect(credentials.warning?.text).toBe("This link puts a user name before its host, which can make it look like another site. It opens evil.example.");
      expect(credentials.warning?.contrast).toBeGreaterThanOrEqual(4.5);
      expect(result.links[`ordinary@${width}`].warning).toBeNull();
      // Not a web link: nothing to show as a destination, and nothing to accept.
      for (const [variant, note] of [
        ["bidiHost", "This is not a web link, so it cannot be opened: https://trusted.example<U+202E>.evil.example/"],
        ["script", "This is not a web link, so it cannot be opened: javascript:alert(document.domain)"],
        ["none", "This request did not include a link."],
      ] as const) {
        const state = result.links[`${variant}@${width}`];
        expect(state.host, variant).toBeNull();
        expect(state.full, variant).toBeNull();
        expect(state.warning?.text, variant).toBe(note);
        expect(state.warning?.hiddenCharacters, variant).toBe(false);
        expect(state.buttons.map((button: { text: string; disabled: boolean }) => [button.text, button.disabled]), variant)
          .toEqual([["Dismiss", false], ["Answer", true]]);
      }
    }
    expect(result.accepted.responses).toEqual([{ pendingId: result.accepted.responses[0]?.pendingId, response: { kind: "mcp", action: "accept" } }]);
    expect(result.refused.responses).toEqual([]);
    expect(result.dismissed.responses).toEqual([{ pendingId: result.dismissed.responses[0]?.pendingId, response: { kind: "mcp", action: "cancel" } }]);
    // Form requests keep their heading, their fields and no link.
    expect(result.form).toMatchObject({ heading: "MCP server form", host: null, full: null, fields: ["repository *"] });
    expect(result.form.subs).toEqual(["github requests the following values.", "Pick a repository."]);

    // A JSON-schema enum property is offered as choices, not free text:
    // enumNames become the shown labels, and a plain property without an
    // enum still gets a free-text field.
    // A choice whose label differs from the value actually sent shows both,
    // so a server cannot label one value with another's meaning; a choice
    // whose label already equals its value shows the label alone.
    expect(result.formEnumStart.fieldControls).toEqual([
      {
        label: "reviewType *", tag: "select",
        options: [
          { value: "", text: "-" },
          { value: "quick", text: "Quick pass (quick)" },
          { value: "deep", text: "Deep review (deep)" },
          { value: "skip", text: "skip" },
          // The RLO in the label is spelled out, not left to reverse the
          // '(delete-all)' suffix it is shown beside.
          { value: "delete-all", text: "View report<U+202E> (delete-all)" },
        ],
      },
      { label: "notes", tag: "input", options: null },
    ]);
    // The required enum field starts unset, so Answer is disabled.
    expect(result.formEnumStart.buttons.map((button: { text: string; disabled: boolean }) => [button.text, button.disabled]))
      .toEqual([["Dismiss", false], ["Answer", true]]);
    expect(result.formEnumAnswered.error).toBeUndefined();
    expect(result.formEnumAnswered.chosen.fieldControls[0].tag).toBe("select");
    // The answer sent is the enum's value, never the shown label.
    expect(result.formEnumAnswered.answered.responses).toEqual([{
      pendingId: result.formEnumAnswered.answered.responses[0]?.pendingId,
      response: { kind: "mcp", action: "accept", content: { reviewType: "deep" } },
    }]);

    // An empty enum (Core itself accepts enum: []) still offers only the
    // placeholder choice; a required field with no valid choice can never be
    // answered, and says so.
    expect(result.formEnumEmptyStart.fieldControls).toEqual([
      { label: "category *", tag: "select", options: [{ value: "", text: "-" }] },
    ]);
    expect(result.formEnumEmptyStart.buttons.map((button: { text: string; disabled: boolean }) => [button.text, button.disabled]))
      .toEqual([["Dismiss", false], ["Answer", true]]);
    expect(result.formEnumEmptyStart.fieldNotes.some((text: string) => /no valid choice/i.test(text))).toBe(true);

    // A digit typed with the new select focused stays the select's own
    // native interaction; it never answers the sheet.
    expect(result.selectDigitTyped.responses).toEqual([]);

    // Question keys: a digit picks an option, but not one typed into a field.
    expect(result.picked.picked).toBe("JSON");
    expect(result.typedInAnswer.answerBox).toBe("2");
    // Typing an answer of one's own clears the preselected option; no digit picked one.
    expect(result.typedInAnswer.picked).toBeNull();
    expect(result.typedInComposer.draft).toBe("3");
    expect(result.typedInComposer.picked).toBe("Text");
    for (const state of [result.picked, result.typedInAnswer, result.typedInComposer]) expect(state.responses).toEqual([]);
    expect(result.opened).toEqual([]);
    expect(result.network).toEqual([]);
    expect(result.errors).toEqual([]);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120_000);
