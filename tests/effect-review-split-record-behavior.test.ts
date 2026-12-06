import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// Core before agenc-core #3609 could split a chat's action record across two
// project databases when a restart found the chat's folder in another project.
// Released Core refuses such a record (RUN_ID_AMBIGUOUS) on every read, so the
// card's Refresh can never work; a Core that reads it says it is partial. With
// the chat look on, the card says so in plain words. With the switch off it
// reads and draws exactly as before (markup recorded from e02917f2).
const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

const RECORDED_FAILURE_CARD =
  "<section class=\"permission-request effect-review-card\" aria-labelledby=\"ID\"><div class=\"permission-request-header\"><svg viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M8 1.7 13 3.6v4.1c0 3.1-2.4 5.3-5 6.6-2.6-1.3-5-3.5-5-6.6V3.6L8 1.7Z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M8 5v3.2M8 10.4v.1\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></svg><h2 id=\"ID\">Could not read this session's actions</h2></div><p class=\"effect-review-lead\">AgenC could not check whether an action in this session is waiting for your answer. Refresh to try again, or if an error names a call id, type /resolve with it.</p><div class=\"permission-request-footer\"><div class=\"permission-request-actions\"><button type=\"button\" class=\"permission-decision\">Refresh</button></div></div></section>";
const RECORDED_REVIEW_CARD =
  "<section class=\"permission-request effect-review-card\" aria-labelledby=\"ID\" data-effect-call=\"call-0\"><div class=\"permission-request-header\"><svg viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M8 1.7 13 3.6v4.1c0 3.1-2.4 5.3-5 6.6-2.6-1.3-5-3.5-5-6.6V3.6L8 1.7Z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path><path d=\"M8 5v3.2M8 10.4v.1\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></svg><h2 id=\"ID\">Did this action take effect?</h2><span class=\"permission-request-tool\" title=\"exec_command\">Run a command</span></div><p class=\"effect-review-lead\">AgenC cannot tell whether this action finished, so this session is paused. Say what happened to continue.</p><div id=\"ID\" class=\"perm-sheet-drawer \" aria-hidden=\"true\" inert=\"\"><div class=\"effect-review-details\"><div class=\"perm-sheet-file-preview\"><div class=\"perm-sheet-file-preview-label\">Tool call</div><pre class=\"perm-sheet-input\">exec_command\ncall-0</pre></div><div class=\"perm-sheet-file-preview\"><div class=\"perm-sheet-file-preview-label\">Arguments</div><pre class=\"perm-sheet-input\">{\"cmd\":\"touch done\"}</pre></div><div class=\"perm-sheet-file-preview\"><div class=\"perm-sheet-file-preview-label\">Output</div><pre class=\"perm-sheet-input\">IPC connection lost</pre></div><div class=\"effect-review-evidence\"><span>Recorded, fingerprint aaaaaaaa…</span><button type=\"button\" class=\"permission-request-details effect-review-copy\" title=\"Copy the full evidence record\"><svg viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><rect x=\"5.5\" y=\"5.5\" width=\"8\" height=\"8\" rx=\"1.5\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></rect><path d=\"M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></svg>Copy record</button></div><p class=\"permission-request-reason effect-review-note\">“I cannot tell” abandons this action without claiming it succeeded. Check its state before asking to repeat it.</p></div></div><div class=\"permission-request-footer\"><button type=\"button\" class=\"permission-request-details effect-review-toggle\" aria-expanded=\"false\" aria-controls=\"ID\"><svg viewBox=\"0 0 16 16\" width=\"16\" height=\"16\" aria-hidden=\"true\" focusable=\"false\"><path d=\"M4 6.2 8 10.2l4-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"></path></svg>Details</button><div class=\"permission-request-actions\"><button type=\"button\" class=\"permission-decision\" title=\"Nothing changed. The agent may try it again.\" aria-description=\"Nothing changed. The agent may try it again.\">It had no effect</button><button type=\"button\" class=\"permission-decision\" title=\"It finished. The agent will not repeat it.\" aria-description=\"It finished. The agent will not repeat it.\">It did take effect</button><button type=\"button\" class=\"permission-decision\" title=\"Abandons this action without claiming it succeeded.\" aria-description=\"Abandons this action without claiming it succeeded.\">I cannot tell</button></div></div></section>";

interface Snapshot { card: string | null; text: string | null; note: string | null; buttons: string[] }
interface Result {
  split: Snapshot; partialNone: Snapshot; partialReview: Snapshot; plainReads: number; recordReads: number;
  /** Chat look only: the refused card for each reason Core gives (agenc-core #3616), and one it does not know. */
  reasons?: Record<string, Snapshot>;
}

/** The reasons a Core with agenc-core #3616 sends with RUN_ID_AMBIGUOUS, and one from a newer Core. */
const REASONS = ["project_split", "duplicate_run_id", "admission_owner_unproved", "admission_record_limit", "a_reason_from_a_newer_core"];

/** React's generated ids differ by render order, not by markup. */
const normalized = (html: string | null) => html?.replace(/ (id|aria-labelledby|aria-controls)="[^"]*"/g, ' $1="ID"') ?? null;

async function drive(timeline: boolean): Promise<Result> {
  const dir = await mkdtemp(join(tmpdir(), "effect-review-split-record-"));
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      installDevMock();window.agenc.platform='linux';
      if(${JSON.stringify(timeline)})window.agenc.timeline=true;
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const review={attempt:{runId:'conv-fixture',stepId:'tool:turn-2:call-0',unknownEventId:'event:10',unknownSequence:10},toolCallId:'call-0',toolName:'exec_command',arguments:'{"cmd":"touch done"}',output:'IPC connection lost',reason:'unknown_outcome',evidenceRef:'desktop-effect-review:sha256:'+'a'.repeat(64),evidenceSha256:'a'.repeat(64),evidence:'{"record":"exact fixture"}'};
      const fixture={mode:'split',reason:undefined,plainReads:0,recordReads:0};window.fixture=fixture;
      // Released Core: the plain read fails with Core's words; the chat look's read says split.
      window.agenc.effectReviews=async id=>{fixture.plainReads+=1;if(id!=='mock-session-1')return [];if(fixture.mode==='split')throw new Error('run id conv-fixture has conflicting or unproved journal/admission owners');return fixture.mode==='partial-review'?[review]:[];};
      window.agenc.effectReviewRecord=async id=>{fixture.recordReads+=1;if(id!=='mock-session-1')return {reviews:[],record:'whole'};return fixture.mode==='split'?{reviews:[],record:'split',...(fixture.reason?{reason:fixture.reason}:{})}:{reviews:fixture.mode==='partial-review'?[review]:[],record:'partial'};};
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path'),fs=require('node:fs/promises');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<150;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-600)'));};
        const reread=(mode,reason)=>js('window.fixture.mode='+JSON.stringify(mode)+';window.fixture.reason='+JSON.stringify(reason)+';window.dispatchEvent(new CustomEvent("agenc:effect-reviews-changed",{detail:{sessionId:"mock-session-1"}}));return true;');
        const result={};
        const snap=async name=>{
          await new Promise(r=>setTimeout(r,150));
          result[name]=await js('const c=document.querySelector(".effect-review-card"),n=document.querySelector(".effect-review-partial");return {card:c?c.outerHTML:null,text:c?c.innerText:null,note:n?n.innerText:null,buttons:c?[...c.querySelectorAll("button")].map(b=>b.textContent):[]};');
          if(process.env.CAPTURES){await fs.mkdir(process.env.CAPTURES,{recursive:true});await fs.writeFile(path.join(process.env.CAPTURES,(${JSON.stringify(timeline)}?'on-':'off-')+name+'.png'),(await win.webContents.capturePage()).toPNG());}
        };
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector("[data-session-id=mock-session-1] .session-item-main")');
        await js('document.querySelector("[data-session-id=mock-session-1] .session-item-main").click()');
        await until('document.querySelector(".effect-review-card")');
        await snap('split');
        if(${JSON.stringify(timeline)}){
          // The bridge passes on only the four reasons it knows (effect-review-split-record-bridge.test.ts); the
          // card words whatever it is handed, and anything else as no reason.
          result.reasons={};
          for(const reason of ${JSON.stringify(REASONS)}){
            await reread('split',reason);
            const known=${JSON.stringify(REASONS.slice(0, 4))}.includes(reason)?reason:'none';
            await until('document.querySelector(".effect-review-card")?.dataset.effectReason==='+JSON.stringify(known));
            await snap('reason-'+reason);
            result.reasons[reason]=result['reason-'+reason];delete result['reason-'+reason];
          }
        }
        await reread('partial-none');
        await until(${JSON.stringify(timeline)}?'!!document.querySelector(".effect-review-partial")&&!document.querySelector(".effect-review-card")':'!document.querySelector(".effect-review-card")');
        await snap('partialNone');
        await reread('partial-review');
        await until('document.querySelector(".effect-review-card")?.dataset.effectCall==="call-0"');
        await snap('partialReview');
        console.log('RESULT:'+JSON.stringify({...result,plainReads:await js('return window.fixture.plainReads'),recordReads:await js('return window.fixture.recordReads')}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", CAPTURES: process.env.EFFECT_REVIEW_CAPTURES ?? "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 25000);
      child.stdout.on("data", (x) => text += x); child.stderr.on("data", (x) => text += x);
      child.on("error", fail); child.on("close", (code) => { clearTimeout(timer); code === 0 ? done(text) : fail(Error(text)); });
    });
    return JSON.parse(output.split("\n").find((line) => line.startsWith("RESULT:"))!.slice(7)) as Result;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** One chat-look run serves both of its tests. */
let chatLook: Promise<Result> | undefined;
const driveChatLook = () => chatLook ??= drive(true);

describe("the actions card of a chat whose action record an earlier restart split", () => {
  it("says so in plain words with the chat look, offers no Refresh, and notes a partial record", async () => {
    const result = await driveChatLook();
    // A Core that refuses and gives no reason (released Core): plain words, and no button that cannot work.
    expect(result.split.text).toContain("This chat's action record cannot be read");
    expect(result.split.text).toContain("AgenC refused to read it, so it cannot check whether an action in this chat is waiting for your answer. If an error names a call id, type /resolve with it.");
    expect(result.split.text).not.toContain("restart");
    expect(result.split.buttons).toEqual([]);
    // A Core that reads it: the actions show, with a short note.
    expect(result.partialNone.card).toBeNull();
    expect(result.partialNone.note).toBe("This chat's action record is partial: an earlier restart split it.");
    expect(result.partialReview.text).toContain("Did this action take effect?");
    expect(result.partialReview.buttons).toEqual(["Copy record", "Details", "It had no effect", "It did take effect", "I cannot tell"]);
    expect(result.partialReview.note).toBe("This chat's action record is partial: an earlier restart split it.");
    expect(result.plainReads).toBe(0);
    for (const snapshot of [result.split, result.partialNone, result.partialReview, ...Object.values(result.reasons ?? {})]) {
      expect(`${snapshot.text ?? ""}${snapshot.note ?? ""}`).not.toContain("—");
    }
  }, 40000);

  it("words the card by the reason Core gives for refusing the record, and offers no Refresh for any", async () => {
    const { reasons } = await driveChatLook();
    const card = (reason: string) => {
      const snapshot = reasons?.[reason];
      expect(snapshot?.buttons, reason).toEqual([]);
      return (snapshot?.text ?? "").replace(/\n+/g, "\n");
    };
    const resolveHint = "If an error names a call id, type /resolve with it.";
    expect(card("project_split")).toBe(`An earlier restart split this chat's action record\nThis version of AgenC cannot read a split record, so it cannot check whether an action in this chat is waiting for your answer. ${resolveHint}`);
    expect(card("duplicate_run_id")).toBe(`Another chat's actions carry this chat's id\nAgenC found two records under one id, so it cannot tell which one is this chat's. ${resolveHint}`);
    expect(card("admission_owner_unproved")).toBe(`AgenC could not confirm where an action in this chat came from\nIts record names an action AgenC has no proof it started, so AgenC does not read the record. ${resolveHint}`);
    expect(card("admission_record_limit")).toBe(`This chat's action record is too long to check\nIt holds more entries than AgenC checks in one read. ${resolveHint}`);
    // A reason from a newer Core reads as none: no restart is named.
    expect(card("a_reason_from_a_newer_core")).toBe(`This chat's action record cannot be read\nAgenC refused to read it, so it cannot check whether an action in this chat is waiting for your answer. ${resolveHint}`);
  }, 40000);

  it("reads and draws as before with the switch off", async () => {
    const result = await drive(false);
    if (process.env.RECORD_EFFECT_REVIEW_MARKUP === "1") {
      console.log(`RECORDED_FAILURE_CARD=${JSON.stringify(normalized(result.split.card))}`);
      console.log(`RECORDED_REVIEW_CARD=${JSON.stringify(normalized(result.partialReview.card))}`);
    }
    expect(result.recordReads).toBe(0);
    expect(result.split.buttons).toEqual(["Refresh"]);
    expect(normalized(result.split.card)).toBe(RECORDED_FAILURE_CARD);
    expect(result.partialNone).toEqual({ card: null, text: null, note: null, buttons: [] });
    expect(normalized(result.partialReview.card)).toBe(RECORDED_REVIEW_CARD);
    expect(result.partialReview.note).toBeNull();
  }, 40000);
});
