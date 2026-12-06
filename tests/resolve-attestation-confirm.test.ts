import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

// A bare `/resolve <call> <disposition>` records the user's own word as the
// review evidence. The real composer must explain that, and what each
// disposition does next, before anything reaches Core.
it("explains a bare /resolve attestation and submits it only after the user confirms", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-resolve-attestation-"));
  const renderer = join(directory, "renderer.js"), html = join(directory, "index.html");
  const main = join(directory, "main.cjs"), profile = join(directory, "profile");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import './src/renderer/styles.css';
        window.agenc=new Proxy({},{get:()=>()=>new Promise(()=>{})});
        const resolved=[];
        const root=createRoot(document.getElementById('root'));
        const render=sessionId=>root.render(<Composer resolveSessionId={sessionId} running={false} disabled={false} modes={[]} runtimeModes={[]}
          chips={{modelLabel:'fixture',modelOptions:[],onPickModel:()=>{},permissionLabel:'default',permissionValue:'default',permissionOptions:[],onPickPermission:()=>{}}}
          onSend={()=>true} onStop={()=>{}}
          onResolve={async command=>{resolved.push(command);return true;}}/>);
        render('session-a');
        window.resolveFixture={
          switchSession:id=>render(id),
          resolved:()=>JSON.parse(JSON.stringify(resolved)),
          dialog:()=>{const node=document.querySelector('[role="alertdialog"]');return node?{text:node.textContent,labelled:!!node.getAttribute('aria-labelledby'),inBody:node.closest('#root')===null}:null;},
          draft:()=>document.querySelector('textarea[aria-label="Message"]').value,
          focusDraft:()=>{const t=document.querySelector('textarea[aria-label="Message"]');t.focus();t.select();},
          click:label=>{const button=[...document.querySelectorAll('[role="alertdialog"] button')].find(b=>b.textContent.trim()===label);button?.click();},
        };
      `, resolveDir: repo, sourcefile: "resolve-attestation-fixture.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: renderer, logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(html, '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(main, String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.RESOLVE_ATTESTATION_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:900,height:650,show:false,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,offscreen:true}});
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>callback({cancel:/^(https?|wss?):/i.test(request.url)}));
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const state=async()=>{await wait(120);return js('const f=window.resolveFixture;return {dialog:f.dialog(),resolved:f.resolved(),draft:f.draft()};');};
        const submit=async text=>{win.webContents.focus();await js('window.resolveFixture.focusDraft();');win.webContents.insertText(text);await wait(60);
          win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});return state();};
        const click=async label=>{await js('window.resolveFixture.click('+JSON.stringify(label)+');');return state();};
        try{
          await win.loadFile(process.env.RESOLVE_ATTESTATION_HTML);
          await wait(300);
          const result={};
          result.noEffect=await submit('/resolve call_1 confirmed_no_effect');
          result.cancelled=await click('Cancel');
          result.unknown=await submit('/resolve call_1 remains_unknown');
          result.committed=await (async()=>{await click('Cancel');return submit('/resolve call_1 confirmed_committed');})();
          result.confirmed=await click('Record my answer');
          result.evidence=await submit('/resolve call_2 confirmed_no_effect ticket:INC-1 '+'a'.repeat(64));
          result.switchOpen=await submit('/resolve call_3 confirmed_no_effect');
          await js('window.resolveFixture.switchSession("session-b");');
          result.switched=await state();
          process.stdout.write('RESOLVE_ATTESTATION_RESULT:'+JSON.stringify(result)+'\n');
          app.exit(0);
        }catch(error){process.stderr.write(String(error?.stack??error)+'\n');app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [main], {
        cwd: repo,
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", RESOLVE_ATTESTATION_HTML: html, RESOLVE_ATTESTATION_PROFILE: profile },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Resolve attestation harness timed out: ${stderr}`)); }, 40_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => {
        clearTimeout(timer);
        if (code === 0) resolveOutput(stdout);
        else reject(new Error(`Resolve attestation harness exited ${String(code)}: ${stderr}`));
      });
    });
    const marker = "RESOLVE_ATTESTATION_RESULT:";
    const line = output.split("\n").find(entry => entry.startsWith(marker));
    if (!line) throw new Error(`Resolve attestation harness returned no result: ${output}`);
    const result = JSON.parse(line.slice(marker.length));

    // Nothing is sent while the explanation is open.
    expect(result.noEffect.resolved).toEqual([]);
    expect(result.noEffect.dialog).toMatchObject({ labelled: true, inBody: true });
    const noEffect: string = result.noEffect.dialog.text;
    expect(noEffect).toContain("call_1");
    expect(noEffect).toMatch(/no receipt or other independent evidence/i);
    expect(noEffect).toMatch(/new attempt/i);
    expect(noEffect).toMatch(/may happen twice/i);

    // Cancel sends nothing and keeps the draft for editing.
    expect(result.cancelled).toMatchObject({ dialog: null, resolved: [], draft: "/resolve call_1 confirmed_no_effect" });

    const unknown: string = result.unknown.dialog.text;
    expect(unknown).toMatch(/no receipt or other independent evidence/i);
    expect(unknown).toMatch(/abandon/i);
    expect(unknown).not.toMatch(/new attempt/i);
    expect(result.unknown.resolved).toEqual([]);

    const committed: string = result.committed.dialog.text;
    expect(committed).toMatch(/will not repeat it/i);
    expect(result.committed.resolved).toEqual([]);

    // Only the explicit confirmation submits, exactly once, as an attestation.
    expect(result.confirmed.dialog).toBeNull();
    expect(result.confirmed.resolved).toEqual([
      { toolCallId: "call_1", disposition: "confirmed_committed", attestation: "operator" },
    ]);

    // A reference plus digest is document-backed evidence: no extra step.
    expect(result.evidence.dialog).toBeNull();
    expect(result.evidence.resolved).toHaveLength(2);
    expect(result.evidence.resolved[1]).toEqual({
      toolCallId: "call_2", disposition: "confirmed_no_effect", evidenceRef: "ticket:INC-1", evidenceSha256: "a".repeat(64),
    });

    // The explanation belongs to the session it was asked in: switching sessions closes it and sends nothing.
    expect(result.switchOpen.dialog).not.toBeNull();
    expect(result.switched.dialog).toBeNull();
    expect(result.switched.resolved).toHaveLength(2);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 45_000);
