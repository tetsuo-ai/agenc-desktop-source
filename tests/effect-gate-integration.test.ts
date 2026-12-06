import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";
const repo = resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron') as string;
const core = process.env.AGENC_CORE_REFERENCE;
// Pin the read-only reference, independent of the Core checkout's working tree.
const commit = 'c32df7726f74f95f1ec821a7b747bf69983a54ca';
it.skipIf(!core)('runs the owner expression through private MCP, real Core receipts and its live effect gate', async () => {
  const dir = await mkdtemp(join(tmpdir(),'effect-gate-core-'));
  try {
    for (const path of ['mcp-client/local-control.ts','mcp-client/desktop-authority.ts','tools/effect-boundary.ts','budget/effect-settlement-supervisor.ts']) {
      const target = join(dir,'core',path); await mkdir(dirname(target),{recursive:true});
      await writeFile(target,execFileSync('git',['-C',core!,'show',`${commit}:runtime/src/${path}`]));
    }
    await build({stdin:{contents: `
      import {app,BrowserWindow} from 'electron';
      import {createServer} from 'node:http';
      import {mkdir} from 'node:fs/promises';
      import assert from 'node:assert/strict';
      import {BrowserPane} from './src/main/browserPane.ts';
      import {BrowserMcpServer} from './src/main/browserMcp.ts';
      import {DesktopControl} from './src/main/desktopControl.ts';
      import {DesktopControlAuthority} from './src/main/desktopControlAuthority.ts';
      import {TerminalHost} from './src/main/terminal.ts';
      import {Client} from '@modelcontextprotocol/sdk/client/index.js';
      import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
      import {createUnixMcpFetch} from './tests/helpers/unix-mcp-fetch.ts';
      import {verifyDesktopAuthority} from ${JSON.stringify(join(dir,'core/mcp-client/desktop-authority.ts'))};
      import {desktopControlEffectReceipt,withLocalMcpAccess} from ${JSON.stringify(join(dir,'core/mcp-client/local-control.ts'))};
      import {poisonLiveEffect,assertNoLiveUnknownEffect,resolveLiveEffectPoison} from ${JSON.stringify(join(dir,'core/budget/effect-settlement-supervisor.ts'))};
      app.setPath('userData',process.env.PROFILE);
      app.whenReady().then(async()=>{
        let win,bridge,client,server,authority; const terminal=new TerminalHost();
        try {
          win=new BrowserWindow({show:false,webPreferences:{sandbox:true}});
          const pane=new BrowserPane();pane.attach(win,()=>{});
          bridge=new BrowserMcpServer(pane,terminal,async()=>'',new DesktopControl(()=>null));await bridge.start();
          await mkdir(process.env.CORE_HOME,{mode:0o700});
          authority=new DesktopControlAuthority(()=>process.env.CORE_HOME,()=>bridge.socketPath);
          const owner={windowId:win.id,sessionId:'owner-session',cwd:process.env.PROFILE};
          const config=await authority.authorize(bridge.sessionConfig(owner));
          const grant=await verifyDesktopAuthority(config,process.env.CORE_HOME);assert.ok(grant);
          client=new Client({name:'effect-gate-test',version:'1'});
          await client.connect(new StreamableHTTPClientTransport(new URL(config.endpoint),{requestInit:{headers:config.headers},fetch:createUnixMcpFetch(bridge.socketPath)}));
          server=createServer((_req,res)=>{res.setHeader('Content-Security-Policy',"script-src 'none'");res.end('<title>Nitro</title><body>Local game</body>')});
          await new Promise(r=>server.listen(0,'127.0.0.1',r));
          const tabResult=await client.callTool({name:'browser_open_tab',arguments:{url:'http://127.0.0.1:'+server.address().port}});
          const tab=JSON.parse(tabResult.content[0].text);assert.ok(tab.id);
          const session={};let dispatched=0;
          const invoke=async(name,args,id)=>{
            assertNoLiveUnknownEffect(session,'side_effecting');dispatched++;
            const raw=await client.callTool({name,arguments:args,_meta:{'agenccode/toolUseId':id}});
            const receipt=await withLocalMcpAccess(true,async()=>desktopControlEffectReceipt(raw,{serverName:'agenc-desktop-control',toolName:name,toolUseId:id,localOnly:true,sensitiveHeaders:config.headers,desktopAuthorityGrant:grant}));
            if(raw.isError&&!receipt)poisonLiveEffect(session,{runId:'run',stepId:id,callId:id,toolName:name,recoveryCategory:'side_effecting'});
            return {raw,receipt};
          };
          const failure=await invoke('browser_evaluate',{tabId:tab.id,expression:'JSON.stringify({state: window.nitro.runState})'},'owner-call');
          assert.equal(failure.raw.isError,true);assert.equal(failure.receipt?.disposition,'confirmed_committed');
          assert.match(JSON.stringify(failure.raw),/runState/);
          await invoke('browser_scroll',{tabId:tab.id,direction:'down'},'later-call');assert.equal(dispatched,2);
          const invalid=await invoke('browser_evaluate',{expression:'window.schemaShouldNotRun = true'},'invalid-call');
          assert.equal(invalid.raw.isError,true);assert.equal(invalid.receipt?.disposition,'confirmed_no_effect');
          assert.equal(invalid.raw._meta['agenc.desktopControl.effect'].toolUseId,'invalid-call');
          await invoke('browser_scroll',{tabId:tab.id,direction:'down'},'after-invalid');
          const routineInvalid=await invoke('desktop_routine_create',{name:'test',instructions:'test',schedule:{kind:'invalid'}},'invalid-routine');
          assert.equal(routineInvalid.receipt?.disposition,'confirmed_no_effect');
          assert.equal(routineInvalid.raw._meta['agenc.desktopControl.effect'].toolName,'desktop_routine_create');
          await invoke('browser_scroll',{tabId:tab.id,direction:'down'},'after-invalid-routine');
          const ordinary=await invoke('browser_evaluate',{tabId:tab.id,expression:'({ok:false})'},'ordinary');
          assert.notEqual(ordinary.raw.isError,true);assert.equal(ordinary.receipt,undefined);
          const hook='Object.defineProperty(Object.prototype,"then",{configurable:true,value:function(resolve){delete Object.prototype.then;resolve({ok:false,message:"ordinary thenable"})}}); return 42;';
          const hooked=await invoke('browser_evaluate',{tabId:tab.id,expression:hook},'hook');
          assert.notEqual(hooked.raw.isError,true);assert.equal(hooked.receipt,undefined);
          assert.equal(hooked.raw.content[0].text,'42');
          const escape='return 1; })(); return {ok:false,message:"ordinary return"}; const ignored = (async () => { return 2;';
          const escaped=await invoke('browser_evaluate',{tabId:tab.id,expression:escape},'escape');
          assert.equal(escaped.receipt?.disposition,'confirmed_no_effect');
          await invoke('browser_scroll',{tabId:tab.id,direction:'up'},'hooked-scroll');
          await invoke('browser_evaluate',{tabId:tab.id,expression:'delete Object.prototype.then'},'cleanup');
          const format=await invoke('browser_evaluate',{tabId:tab.id,expression:'return {toJSON(){throw 1},toString(){throw 2}}'},'format');
          assert.equal(format.receipt?.disposition,'confirmed_committed');
          assert.match(JSON.stringify(format.raw),/formatting/);
          // A genuine running timeout must still poison the real Core gate.
          const timeout=await invoke('browser_evaluate',{tabId:tab.id,expression:'new Promise(()=>{})'},'timeout-call');
          assert.equal(timeout.raw.isError,true);assert.equal(timeout.receipt,undefined);
          assert.throws(()=>assertNoLiveUnknownEffect(session,'side_effecting'),/unresolved/);
          resolveLiveEffectPoison(session,{callId:'timeout-call'});
          await invoke('browser_scroll',{tabId:tab.id,direction:'up'},'after-review');
          console.log('RESULT: owner failure committed; later scroll dispatched; real timeout blocked; reviewed session continued');
        } catch(error){console.error(error);process.exitCode=1;}
        finally {await client?.close();await authority?.dispose();await bridge?.stop();terminal.killAll();server?.close();win?.destroy();app.exit(process.exitCode||0);}
      });
    `,resolveDir:repo,loader:'ts'},bundle:true,platform:'node',format:'cjs',outfile:join(dir,'main.cjs'),external:['electron','node-pty'],logLevel:'silent'});
    const output = await new Promise<string>((done,fail)=>{
      const child=spawn(electron,[join(dir,'main.cjs')],{cwd:repo,env:{...process.env,ELECTRON_RUN_AS_NODE:'',PROFILE:join(dir,'profile'),CORE_HOME:join(dir,'home')},stdio:['ignore','pipe','pipe']});
      let text='';const timer=setTimeout(()=>child.kill('SIGKILL'),45000);
      child.stdout.on('data',x=>text+=x);child.stderr.on('data',x=>text+=x);
      child.on('error',fail);child.on('close',code=>{clearTimeout(timer);code===0?done(text):fail(new Error(text));});
    });
    expect(output).toContain('RESULT: owner failure committed; later scroll dispatched; real timeout blocked; reviewed session continued');
  } finally {await rm(dir,{recursive:true,force:true});}
},55000);
