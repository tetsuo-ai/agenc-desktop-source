import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("settles only the acknowledged pick and rejects stale reads and generations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "effort-revisions-"));
  try {
    await build({ stdin: { contents: `
      import React from 'react';import{createRoot}from'react-dom/client';
      import{useSessionEffort}from'./src/renderer/src/useSessionEffort.ts';
      function Fixture(){const effort=useSessionEffort({});window.effort=effort;return null}
      createRoot(document.getElementById('root')).render(<Fixture/>);
    `, resolveDir: resolve(import.meta.dirname, ".."), loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent" });
    await writeFile(join(dir, "index.html"), '<div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,webPreferences:{offscreen:true,sandbox:true}});
        await win.loadFile(path.join(__dirname,'index.html'));
        for(let i=0;i<100 && !await win.webContents.executeJavaScript('Boolean(window.effort)');i++)await new Promise(r=>setTimeout(r,10));
        const result=await win.webContents.executeJavaScript('('+(()=>{
          const e=window.effort, result={};
          const value=()=>e.resolve('s','deepseek-v4-pro','deepseek');
          e.pick('s','high');e.submitted('s','old',1);
          e.pick('s','max');e.acknowledge('s','old',1);e.restore('s','low');
          result.newerPick=value();
          e.submitted('s','new',1);const readRevision=e.revision('s');
          e.acknowledge('s','new',1);e.restore('s','low',readRevision);
          result.staleRead=value();
          e.restore('s','low');result.freshRead=value();
          e.pick('s','high');e.submitted('s','stale-generation',1);
          e.acknowledge('s','stale-generation',2);e.restore('s','low');
          result.staleGeneration=value();
          e.submitted('s','fresh-generation',2);e.acknowledge('s','fresh-generation',2);
          e.restore('s','max');result.reconnected=value();
          e.clamp('s','grok-4.7','grok');e.submitted('s','clamp',2);e.acknowledge('s','clamp',2);
          e.restore('s','low');result.settledClamp=value();
          result.beforeRead=e.ready('s',1);e.complete('s',1);
          result.completedRead=e.ready('s',1);result.nextGeneration=e.ready('s',2);
          const token=e.beginHydration('s');e.invalidate('s');
          result.invalidatedRead=e.isCurrentHydration('s',token);
          return result;
        }).toString()+')()');
        process.stdout.write('RESULT:'+JSON.stringify(result)+'\n');
      }catch(e){process.stderr.write(String(e.stack||e));process.exitCode=1}finally{win?.destroy();app.quit()}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const electron = createRequire(import.meta.url)("electron") as string;
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
      child.stdout.on("data", c => stdout += String(c)); child.stderr.on("data", c => stderr += String(c));
      child.on("error", fail); child.on("close", code => { clearTimeout(timer); code === 0 && stdout.includes("RESULT:") ? done(stdout) : fail(Error(stderr || stdout)); });
    });
    expect(JSON.parse(output.split("\n").find(line => line.startsWith("RESULT:"))!.slice(7))).toEqual({
      newerPick: "max", staleRead: "max", freshRead: "low", staleGeneration: "high", reconnected: "max", settledClamp: "low",
      beforeRead: false, completedRead: true, nextGeneration: false, invalidatedRead: false,
    });
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 20000);
