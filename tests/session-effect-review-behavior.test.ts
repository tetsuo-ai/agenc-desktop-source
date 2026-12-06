import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
const repo = resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron') as string;
it('shows canonical evidence in the session and sends only explicit human choices in dark and glass themes',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'effect-review-ui-'));
  try {
    await build({stdin:{contents:String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.setItem('agenc-desktop:session-meta',JSON.stringify({'mock-session-1':{title:'Blocked Nitro game'}}));
      installDevMock();window.agenc.platform='linux';
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const reviews=[0,1,2].map(i=>({attempt:{runId:'run-1',stepId:'tool:turn-1:call-'+i,unknownEventId:'event:'+(10+i),unknownSequence:10+i},toolCallId:'call-'+i,toolName:'browser_evaluate',arguments:'{"expression":"window.nitro.runState"}',output:'IPC connection lost',reason:'unknown_outcome',evidenceRef:'desktop-effect-review:sha256:'+'a'.repeat(64),evidenceSha256:'a'.repeat(64),evidence:'{"record":"exact fixture"}'}));
      const calls=[];window.fixture={calls,reviews};
      // Core's pending list: an answer settles exactly the attempt it names.
      window.agenc.effectReviews=async id=>id==='mock-session-1'?reviews.slice():[];
      window.agenc.resolveToolCall=async request=>{calls.push(request);const at=reviews.findIndex(r=>r.attempt.stepId===request.attempt?.stepId);if(at>=0)reviews.splice(at,1);return {ok:true,sessionId:request.sessionId,resolved:[{toolCallId:request.toolCallId,toolName:'browser_evaluate'}],remaining:reviews.length}};
      createRoot(document.getElementById('root')).render(<App/>);
    `,resolveDir:repo,loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:join(dir,'renderer.js'),logLevel:'silent',loader:{'.woff2':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl'}});
    await writeFile(join(dir,'index.html'),'<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir,'main.cjs'),String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path'),fs=require('node:fs/promises');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<150;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-1000)'));};
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector("[data-session-id=mock-session-1] .session-item-main")');
        await js('document.querySelector("[data-session-id=mock-session-1] .session-item-main").click()');
        await until('document.querySelector(".effect-review-card")');
        if(await js('return window.fixture.calls.length'))throw Error('Resolved without a human choice');
        await js('document.querySelector(".effect-review-card .effect-review-toggle").click()');
        const styles=[];
        for(const theme of ['theme-dark','theme-dark theme-glass']){
          await js('document.documentElement.className='+JSON.stringify(theme));
          await new Promise(r=>setTimeout(r,100));
          styles.push(await js('const c=document.querySelector(".effect-review-card"),s=getComputedStyle(c),r=c.getBoundingClientRect(),k=document.querySelector(".composer").getBoundingClientRect();return {background:s.backgroundColor,color:s.color,text:c.innerText,width:c.clientWidth,scrollWidth:c.scrollWidth,left:r.left,right:r.right,composerLeft:k.left,composerRight:k.right};'));
          if(process.env.CAPTURES){await fs.mkdir(process.env.CAPTURES,{recursive:true});await fs.writeFile(path.join(process.env.CAPTURES,theme.includes('glass')?'glass.png':'dark.png'),(await win.webContents.capturePage()).toPNG());}
        }
        for(const [index,label] of ['It had no effect','It did take effect','I cannot tell'].entries()){
          await until('document.querySelector(".effect-review-card")?.dataset.effectCall==="call-'+index+'"&&![...document.querySelectorAll(".effect-review-card .permission-decision")].some(b=>b.disabled)');
          await js('[...document.querySelectorAll(".effect-review-card .permission-decision")].find(b=>b.textContent==='+JSON.stringify(label)+').click()');
        }
        await until('!document.querySelector(".effect-review-card")');
        console.log('RESULT:'+JSON.stringify({styles,calls:await js('return window.fixture.calls')}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output=await new Promise<string>((done,fail)=>{
      const child=spawn(electron,[join(dir,'main.cjs')],{env:{...process.env,ELECTRON_RUN_AS_NODE:'',CAPTURES:process.env.EFFECT_REVIEW_CAPTURES??''},stdio:['ignore','pipe','pipe']});
      let text='';const timer=setTimeout(()=>child.kill('SIGKILL'),20000);
      child.stdout.on('data',x=>text+=x);child.stderr.on('data',x=>text+=x);
      child.on('error',fail);child.on('close',code=>{clearTimeout(timer);code===0?done(text):fail(Error(text));});
    });
    const result=JSON.parse(output.split('\n').find(s=>s.startsWith('RESULT:'))!.slice(7));
    expect(result.calls).toEqual(['confirmed_no_effect','confirmed_committed','remains_unknown'].map((disposition,i)=>({sessionId:'mock-session-1',toolCallId:'call-'+i,disposition,evidenceRef:'desktop-effect-review:sha256:'+'a'.repeat(64),evidenceSha256:'a'.repeat(64),attempt:{runId:'run-1',stepId:'tool:turn-1:call-'+i,unknownEventId:'event:'+(10+i),unknownSequence:10+i}})));
    for(const style of result.styles){expect(style.left).toBe(style.composerLeft);expect(style.right).toBe(style.composerRight);expect(style.color).not.toBe(style.background);expect(style.scrollWidth).toBeLessThanOrEqual(style.width);expect(style.text).toContain('window.nitro.runState');expect(style.text).not.toContain('—');}
  } finally {await rm(dir,{recursive:true,force:true});}
},30000);
