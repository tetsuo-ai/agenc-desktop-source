import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("keeps consent facts and actions visible across desktop and narrow windows", async () => {
  const dir = await mkdtemp(join(tmpdir(), "agenc-cross-provider-consent-"));
  const profile = join(dir, "profile");
  try {
    await build({ entryPoints: [join(repo, "tests/fixtures/cross-provider-consent-ui.tsx")], bundle: true,
      outfile: join(dir, "renderer.js"), format: "iife", platform: "browser", logLevel: "silent",
      loader: { ".woff2": "file", ".ttf": "file", ".png": "file" } });
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      const path=require('node:path');
      app.setPath('userData',process.env.CONSENT_PROFILE);
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({width:760,height:760,show:false,webPreferences:{offscreen:true,sandbox:true,nodeIntegration:false,contextIsolation:true}});
        const js=source=>win.webContents.executeJavaScript('(async()=>{'+source+'})()');
        const settle=()=>new Promise(resolve=>setTimeout(resolve,80));
        try {
          await win.loadFile(path.join(process.env.CONSENT_DIR,'index.html'));
          const cases=[];
          let pending=1;
          for(const [width,height] of [[360,760],[760,760],[1380,900],[1000,640]]) for(const theme of ['','theme-dark']) {
            win.setContentSize(width,height);
            await js('document.documentElement.className='+JSON.stringify('platform-mac '+theme)+';window.consentRender('+JSON.stringify('p'+(++pending))+');');
            await settle();
            if(process.env.CONSENT_CAPTURE_DIR) require('node:fs').writeFileSync(path.join(process.env.CONSENT_CAPTURE_DIR,'consent-'+width+'x'+height+(theme?'-dark':'-light')+'.png'),(await win.webContents.capturePage()).toPNG());
            const first=await js('const rect=node=>node.getBoundingClientRect();const inside=node=>{if(!node)return false;const r=rect(node);return r.width>0&&r.height>0&&r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight};const fact=label=>[...document.querySelectorAll(".cross-provider-facts-primary dt")].find(node=>node.textContent===label);const body=document.querySelector(".cross-provider-body");const tools=document.querySelector(".cross-provider-tools");const dialog=rect(document.querySelector(".cross-provider-consent"));return {focus:document.activeElement?.textContent,viewport:{width:innerWidth,height:innerHeight},overflow:document.documentElement.scrollWidth>innerWidth,dialog:{left:dialog.left,right:dialog.right,top:dialog.top,bottom:dialog.bottom},visible:{title:inside(document.querySelector(".cross-provider-head h2")),whoPays:inside(fact("Who pays")),price:inside(fact("Price")),limit:inside(fact("Limit"))},buttons:[...document.querySelectorAll(".cross-provider-actions button")].map(node=>({label:node.textContent,inside:inside(node)})),bodyScrollTop:body.scrollTop,toolsCollapsed:!tools.open,toolListHidden:!tools.querySelector("ul").checkVisibility()};');
            await js('document.querySelector(".cross-provider-task button").click();');await settle();
            const task=await js('const p=document.querySelector(".cross-provider-task-text");return {scroll:p.scrollHeight>p.clientHeight,visible:!p.hidden,overflow:document.documentElement.scrollWidth>innerWidth};');
            const scrolled=await js('const body=document.querySelector(".cross-provider-body");document.querySelector(".cross-provider-tools").open=true;body.scrollTop=body.scrollHeight;const inside=node=>{const r=node.getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth&&r.bottom<=innerHeight};return {scrollTop:body.scrollTop,buttonsInside:[...document.querySelectorAll(".cross-provider-actions button")].every(inside)};');
            cases.push({width,height,theme,first,task,scrolled});
          }
          await js('window.consentRender("p1");');await settle();
          await js('window.consentResponses=[];document.querySelector(".cross-provider-consent").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}));');
          const enter=await js('return window.consentResponses;');
          await js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));');
          const escape=await js('return window.consentResponses;');
          await js('window.consentResponses=[];document.querySelectorAll(".cross-provider-actions button")[1].click();');
          const once=await js('return window.consentResponses;');
          await js('window.consentResponses=[];document.querySelectorAll(".cross-provider-actions button")[2].click();');
          const session=await js('return window.consentResponses;');
          process.stdout.write('CONSENT_UI:'+JSON.stringify({cases,enter,escape,once,session})+'\n');
          app.quit();
        } catch(error) { console.error(error); app.exit(1); }
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, [join(dir, "main.cjs")], { cwd: repo, env: { ...process.env, CONSENT_PROFILE: profile, CONSENT_DIR: dir }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Consent UI timed out: ${stderr}`)); }, 25_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(`Consent UI exited ${code}: ${stderr}`)); });
    });
    const result = JSON.parse(output.split("\n").find(line => line.startsWith("CONSENT_UI:"))!.slice(11));
    for (const entry of result.cases) {
      expect(entry.first.focus).toBe("Deny");
      expect(entry.first.viewport).toEqual({ width: entry.width, height: entry.height });
      expect(entry.first.overflow).toBe(false);
      expect(entry.first.dialog.left).toBeGreaterThanOrEqual(0);
      expect(entry.first.dialog.right).toBeLessThanOrEqual(entry.width);
      expect(entry.first.dialog.top).toBeGreaterThanOrEqual(0);
      expect(entry.first.dialog.bottom).toBeLessThanOrEqual(entry.height);
      expect(entry.first.visible).toEqual({ title: true, whoPays: true, price: true, limit: true });
      expect(entry.first.buttons).toEqual([
        { label: "Deny", inside: true }, { label: "Allow once", inside: true },
        { label: "Allow for this session", inside: true },
      ]);
      expect(entry.first.bodyScrollTop).toBe(0);
      expect(entry.first.toolsCollapsed).toBe(true);
      expect(entry.first.toolListHidden).toBe(true);
      expect(entry.task).toEqual({ scroll: true, visible: true, overflow: false });
      expect(entry.scrolled.buttonsInside).toBe(true);
      if (entry.width === 1000 && entry.height === 640) expect(entry.scrolled.scrollTop).toBeGreaterThan(0);
    }
    expect(result.enter).toEqual([]);
    expect(result.escape).toEqual([{ pendingId: "p1", decision: { behavior: "deny", reason: "Cross-provider sub-agent declined by user" } }]);
    expect(result.once).toEqual([{ pendingId: "p1", decision: { behavior: "allow", scope: "once", approvalKind: "cross_provider_spawn" } }]);
    expect(result.session).toEqual([{ pendingId: "p1", decision: { behavior: "allow", scope: "session", approvalKind: "cross_provider_spawn" } }]);
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 30_000);
