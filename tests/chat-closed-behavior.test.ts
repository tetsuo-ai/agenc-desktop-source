import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

// Core with agenc-core #3613 refuses to reopen a chat whose saved compaction
// summary is damaged, for good, in one sentence. The chat said "Couldn't open
// this chat." with Try again, which can never work, and a message typed there
// failed after retries. With the chat look it shows Core's sentence, offers no
// Try again, and its composer takes no message; every other chat opens as
// before. With the switch off nothing changes. The App runs on the dev mock;
// the main process's answer is what Electron hands on (chat-closed-reopen-bridge.test.ts).
const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const SENTENCE = "This chat cannot be opened because the summary saved when it was compacted is damaged.";

interface Look { notice: string | null; noticeButtons: string[]; composerDisabled: boolean | null; placeholder: string | null; messages: number }
interface Result { closed: Look; other: Look; closedAgain: Look }

async function drive(timeline: boolean): Promise<Result> {
  const dir = await mkdtemp(join(tmpdir(), "chat-closed-"));
  // What the main process throws for the damaged chat: with the chat look Core's sentence, marked; without, as before.
  const refusal = timeline ? `ChatClosedByCore: ${SENTENCE}`
    : "Error: Session mock-session-1 could not verify its agent after a resume attempt. Retry opening the conversation.";
  try {
    await build({ stdin: { contents: String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      installDevMock();window.agenc.platform='linux';
      if(${JSON.stringify(timeline)})window.agenc.timeline=true;
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const transcript=window.agenc.transcript;window.reads={closed:0,other:0};
      window.agenc.transcript=async(id,...rest)=>{
        if(id==='mock-session-1'){window.reads.closed+=1;throw new Error("Error invoking remote method 'agenc:transcript': "+${JSON.stringify(refusal)});}
        window.reads.other+=1;return transcript(id,...rest);
      };
      createRoot(document.getElementById('root')).render(<App/>);
    `, resolveDir: repo, loader: "tsx" }, bundle: true, format: "iife", platform: "browser", outfile: join(dir, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path'),fs=require('node:fs/promises');
      app.setPath('userData',path.join(__dirname,'profile'));app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const until=async s=>{for(let i=0;i<200;i++){if(await js('return '+s))return;await new Promise(r=>setTimeout(r,30));}throw Error('Missing '+s+' '+await js('return JSON.stringify({notice:[...document.querySelectorAll("div.notice-line.chat-open")].map(n=>n.innerText),msgs:document.querySelectorAll(".msg-user, .msg-assistant").length,active:document.querySelector(".session-item.active")?.dataset.sessionId})'));};
        const open=id=>js('document.querySelector("[data-session-id='+id+'] .session-item-main").click();return true;');
        const look=async name=>{
          await new Promise(r=>setTimeout(r,400));
          const value=await js('const n=document.querySelector("div.notice-line.chat-open"),t=document.querySelector(".composer textarea");return {notice:n?n.querySelector("span")?.innerText??null:null,noticeButtons:n?[...n.querySelectorAll("button")].map(b=>b.textContent):[],composerDisabled:t?t.disabled:null,placeholder:t?t.getAttribute("placeholder"):null,messages:document.querySelectorAll(".msg-user, .msg-assistant").length};');
          if(process.env.CAPTURES){await fs.mkdir(process.env.CAPTURES,{recursive:true});await fs.writeFile(path.join(process.env.CAPTURES,(${JSON.stringify(timeline)}?'on-':'off-')+name+'.png'),(await win.webContents.capturePage()).toPNG());}
          return value;
        };
        await win.loadFile(path.join(__dirname,'index.html'));
        await until('document.querySelector("[data-session-id=mock-session-1] .session-item-main")');
        await open('mock-session-1');
        await until('!!document.querySelector("div.notice-line.chat-open")');
        const closed=await look('closed');
        await open('mock-session-2');
        await until('document.querySelectorAll(".msg-user, .msg-assistant").length>0&&!document.querySelector("div.notice-line.chat-open")');
        const other=await look('other');
        await open('mock-session-1');
        await until('!!document.querySelector("div.notice-line.chat-open")');
        const closedAgain=await look('closed-again');
        console.log('RESULT:'+JSON.stringify({closed,other,closedAgain}));
      }catch(e){console.error(e.stack||e);process.exitCode=1}finally{win?.destroy();app.exit(process.exitCode||0)}});
    `);
    const output = await new Promise<string>((done, fail) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "", CAPTURES: process.env.CHAT_CLOSED_CAPTURES ?? "" }, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.stdout.on("data", (x) => text += x); child.stderr.on("data", (x) => text += x);
      child.on("error", fail); child.on("close", (code) => { clearTimeout(timer); code === 0 ? done(text) : fail(Error(text)); });
    });
    return JSON.parse(output.split("\n").find((line) => line.startsWith("RESULT:"))!.slice(7)) as Result;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("a chat Core closed because its saved compaction summary is damaged", () => {
  it("shows Core's sentence with no Try again, takes no message, and leaves other chats working, with the chat look", async () => {
    const { closed, other, closedAgain } = await drive(true);
    for (const look of [closed, closedAgain]) {
      expect(look.notice).toBe(SENTENCE);
      expect(look.noticeButtons).toEqual([]);
      expect(look.composerDisabled).toBe(true);
      expect(look.placeholder).toBe("this chat can't be continued here, start a new session to keep working");
    }
    expect(other.notice).toBeNull();
    expect(other.messages).toBeGreaterThan(0);
    expect(other.composerDisabled).toBe(false);
    expect(`${closed.notice}${closed.placeholder}`).not.toContain("\u2014");
  }, 60000);

  it("says what it said before, with Try again, with the switch off", async () => {
    const { closed, other } = await drive(false);
    expect(closed.notice).toBe("Couldn't open this chat.");
    expect(closed.noticeButtons).toEqual(["Try again"]);
    expect(closed.composerDisabled).toBe(false);
    expect(other.notice).toBeNull();
    expect(other.messages).toBeGreaterThan(0);
  }, 60000);
});
