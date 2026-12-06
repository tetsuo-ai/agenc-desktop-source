import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// A reopened turn's patch steps, as the chat look draws them from Core's
// transcript schema 3 (with agenc-core #3615 an apply_patch call's digest
// names its files: `paths`, one per line, and `path` for one file). A
// multi-file patch read "Edited files", and a step opened to "$ notes.txt" as
// if it were a command. Now its title counts the files, and it opens to the
// turn's change for them: Core's record, or the diff this app kept. A step
// whose files Core's record does not list opens to nothing. The steps are
// built by the real path (snapshot, extras, turn model, plan) and drawn by
// StepList in Electron; each step head is clicked.
const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

interface Step {
  title: string; chevron: boolean; detail: string | null; command: string | null; files: string[]; diff: string | null;
  /** How the opened change is laid out by the app's own stylesheet: as the changes card's rows, in a box. */
  layout: { rowDisplay: string | null; firstRowLine: string | null; boxBorder: string | null; added: string | null } | null;
}

async function drive(kept: boolean): Promise<Step[]> {
  const dir = await mkdtemp(join(tmpdir(), "reopened-edit-step-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{StepList}from'./src/renderer/src/components/TimelineWork.tsx';
      import{timelinePlan}from'./src/renderer/src/timeline.ts';
      import{withSnapshotSteps}from'./src/renderer/src/turnModel.ts';
      import{reduceTranscriptSnapshot}from'./src/renderer/src/turnExtras.ts';
      import{stepLabel}from'./src/renderer/src/components/ActivityGroup.tsx';
      import'./src/renderer/styles.css';
      const kept=${JSON.stringify(kept)};
      // The diff this app kept for the turn (read per file from the main process).
      window.agenc={turnFileDiff:async(session,turn,path)=>session==='s1'&&turn==='t1'&&path==='notes.txt'
        ?'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,3 @@\n alpha\n beta\n+delta\n':null};
      const changes={from:'checkpoint',note:'Read-only workspace comparison.',files:[{path:'notes.txt',op:'modified',added:1,removed:0},{path:'src/todo.txt',op:'created',added:2,removed:0},{path:'README.md',op:'modified',added:1,removed:1}]};
      const snapshot={schemaVersion:2,sessionId:'s1',entries:[],turnResults:[{turnId:'t1',committedSequence:9,outcome:'completed'}],timelineTurns:[{turnId:'t1',toolCalls:[
        {callId:'c1',toolName:'apply_patch',inputDigest:{paths:'notes.txt\nsrc/todo.txt'},isError:false},
        {callId:'c2',toolName:'apply_patch',inputDigest:{path:'README.md',paths:'README.md'},isError:false},
        {callId:'c3',toolName:'apply_patch',inputDigest:{path:'gone.txt',paths:'gone.txt'},isError:false}],
        ...(kept?{}:{changes})}],
        // The turn this app watched: its kept record holds Core's comparison with the diff (kept in the main process).
        ...(kept?{keptTurnWork:[{turnId:'t1',startedAt:1,endedAt:2,stopReason:'completed',events:[{at:1,event:{type:'turn_changes',turnId:'t1',changes:{...changes,hasDiff:true}}}]}]}:{})};
      const extras=reduceTranscriptSnapshot({},snapshot).s1;
      const items=[{kind:'user',id:'u1',text:'edit the notes',turnId:'t1'},{kind:'assistant',id:'a1',text:'Done.',turnId:'t1'},
        {kind:'turn-result',id:'r1',ok:true,stopReason:'completed',text:'',turnId:'t1',durationMs:4000}];
      const plan=timelinePlan(withSnapshotSteps(items,extras),false,{keep:()=>false,absorbed:new Set(),extras,title:item=>stepLabel(item,true)});
      const fold=[...plan.blockAt.values()].find(block=>block.kind==='fold');
      createRoot(document.getElementById('root')).render(<StepList cwd="/project" sessionId="s1" steps={fold.steps}/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1000,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const wait=ms=>new Promise(r=>setTimeout(r,ms));
        await win.loadFile(path.join(__dirname,'index.html'));
        for(let i=0;i<100&&!(await js('return document.querySelectorAll(".ag-step").length>=3'));i++)await wait(30);
        const count=await js('return document.querySelectorAll(".ag-step").length');
        const steps=[];
        for(let i=0;i<count;i++){
          await js('document.querySelectorAll(".ag-step > .ag-step-head")['+i+'].click();return true;');
          await wait(150);
          // Open the step's first file, when it lists any, to its diff.
          await js('document.querySelectorAll(".ag-step")['+i+'].querySelector(".tl-file")?.click();return true;');
          await wait(400);
          steps.push(await js('const s=document.querySelectorAll(".ag-step")['+i+'],d=s.querySelector(".ag-step-detail");return {title:s.querySelector(".ag-step-label").innerText,chevron:!!s.querySelector(".ag-chevron"),detail:d?d.innerText.replace(/\\n+/g," | "):null,command:s.querySelector(".ag-cmd")?.innerText??null,files:[...s.querySelectorAll(".tl-file")].map(f=>[...f.querySelectorAll("span")].map(x=>x.textContent).join(" ")),diff:s.querySelector(".tl-diff")?.innerText.replace(/\\n+/g," | ")??null,layout:(()=>{const row=s.querySelector(".tl-file"),box=s.querySelector(".tl-step-change"),plus=s.querySelector(".tl-added");if(!row)return null;return {rowDisplay:getComputedStyle(row).display,firstRowLine:getComputedStyle(row.closest("li")).borderTopWidth,boxBorder:box?getComputedStyle(box).borderTopStyle:null,added:plus?getComputedStyle(plus).color:null};})()};'));
        }
        console.log('RESULT:'+JSON.stringify(steps));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 25000);
      child.stdout.on("data", (x) => text += x); child.stderr.on("data", (x) => text += x);
      child.on("error", fail); child.on("close", (code) => { clearTimeout(timer); code === 0 ? done(text) : fail(Error(text)); });
    });
    return JSON.parse(output.split("\n").find((line) => line.startsWith("RESULT:"))!.slice(7)) as Step[];
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("a reopened patch step in the chat look", () => {
  it("counts the files Core names and opens to the turn's change from Core's record, never to a command", async () => {
    const [many, one, unknown] = await drive(false);
    expect(many!.title).toBe("Edited 2 files");
    expect(many!.files).toEqual(["notes.txt update +1 −0", "src/todo.txt add +2 −0"]);
    // Core's record holds no diff, and this app kept none: the file says so.
    expect(many!.diff).toBe("Diff not available for this file.");
    expect(one!.title).toBe("Edited README.md");
    expect(one!.files).toEqual(["README.md update +1 −1"]);
    // A file Core's comparison does not list: nothing is known, so the step does not open.
    expect(unknown!.title).toBe("Edited gone.txt");
    expect(unknown!.chevron).toBe(false);
    expect(unknown!.detail).toBeNull();
    for (const step of [many, one, unknown]) expect(step!.command).toBeNull();
    // Laid out as the changes card's own rows, in its box, with no line above the first file; Core's note about the
    // whole comparison stays on the turn's Changes card.
    for (const step of [many, one]) {
      expect(step!.layout).toMatchObject({ rowDisplay: "grid", firstRowLine: "0px", boxBorder: "solid" });
      expect(step!.layout!.added).not.toBe("rgb(0, 0, 0)");
      expect(step!.detail).not.toContain("Read-only workspace comparison.");
    }
  }, 40000);

  it("opens to the diff this app kept for a turn it watched", async () => {
    const [many] = await drive(true);
    expect(many!.title).toBe("Edited 2 files");
    expect(many!.files).toEqual(["notes.txt update +1 −0", "src/todo.txt add +2 −0"]);
    expect(many!.diff).toContain("delta");
    expect(many!.command).toBeNull();
  }, 40000);
});
