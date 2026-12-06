import {execFileSync} from "node:child_process";
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {build} from "esbuild";
import {expect,it,vi} from "vitest";
import {MarketHost,marketSocketPath} from "../../../src/main/market/marketHost.js";
import {backgroundName,processManager,unlockSocketPath,type BackgroundSpec} from "../../../src/main/market/marketBackground.js";
import {packagedWallet} from "../../../src/main/market/pinnedWallet.js";

const release = process.env.AGENC_RELEASE_016;
const pinned = process.env.AGENC_UPGRADE_BUNDLE;
it.skipIf(!release || !pinned).each(["idle","active"])("upgrades the released 0.1.16 background wallet (%s)",async mode=>{
  const desktop=join(release!,"release-desktop"), protocol=join(release!,"release-protocol");
  expect(execFileSync("git",["-C",desktop,"rev-parse","HEAD"],{encoding:"utf8"})).toMatch(/^b3edc281/);
  expect(execFileSync("git",["-C",protocol,"rev-parse","HEAD"],{encoding:"utf8"})).toMatch(/^0fbbe0f4/);
  const profile=mkdtempSync(join(tmpdir(),"up16-")), module=join(profile,"desktop-016.mjs");
  const entry=packagedWallet(pinned!);
  expect(entry).toBeTruthy();
  const name=backgroundName(profile,"mainnet"),folder=join(profile,"wallet","background");
  const base=processManager(), spec:BackgroundSpec={name,folder,env:{},command:[]};
  const started:string[][]=[],stops:number[]=[];
  const manager={...base,start:async(s:BackgroundSpec)=>{
    started.push([...s.command]);
    await base.start(s);
  },stop:async(s:BackgroundSpec)=>{
    if(s.name===name) stops.push(await base.pid!(s) ?? 0);
    await base.stop(s);
  }};
  let host:MarketHost|undefined;
  try {
    const mod = (file:string)=>JSON.stringify(join(desktop,"src/main/market",file));
    await build({stdin:{contents:'export {MarketHost} from '+mod("marketHost.ts")+';export {processManager} from '+mod("marketBackground.ts")+';',
      resolveDir:desktop},nodePaths:[resolve("node_modules")],bundle:true,format:"esm",platform:"node",outfile:module,logLevel:"silent"});
    execFileSync(process.execPath,[resolve("tests/fixtures/room-agent/release016.mjs"),module,profile,
      join(protocol,"packages/agenc-wallet/dist/cli.js"),mode],{timeout:45000,stdio:["ignore","pipe","pipe"]});
    const pid=await base.pid!(spec);
    const socket=marketSocketPath(profile,"mainnet");
    expect(JSON.parse(readFileSync(join(profile,"release-command.json"),"utf8")).at(-1)).toBe(unlockSocketPath(socket));
    if(mode==="active") await vi.waitFor(()=>expect(existsSync(join(profile,"working"))).toBe(true),{timeout:130000,interval:200});
    const logs:string[]=[];
    host=new MarketHost({userDataPath:profile,resolveService:()=>entry,resolveNode:()=>process.execPath,
      unlockSecret:()=>Buffer.alloc(32,17),rpcUrl:()=>"http://127.0.0.1:9",serviceEnv:()=>({PATH:process.env.PATH,HOME:profile,TMPDIR:process.env.TMPDIR}),
      background:()=>manager,backgroundAllowed:network=>network==="mainnet",walletUpdateLookMs:50,
      onEvent:()=>{},onState:()=>{},log:line=>logs.push(line)});
    await host.ensureStarted();
    expect(host.state.status,logs.join("\n")).toBe("ready");
    if(mode==="active"){
      const overview=await host.call("overview",{});
      expect(overview.ok && overview.result).toMatchObject({agents:expect.arrayContaining([expect.objectContaining({earn:expect.objectContaining({state:expect.stringMatching(/working|finishing/)})})])});
      expect(await base.pid!(spec)).toBe(pid);
      expect(started).toHaveLength(0);
      writeFileSync(join(profile,"continue"),"");
    }
    await vi.waitFor(()=>expect(started).toHaveLength(1),{timeout:150000,interval:150});
    expect(stops).toEqual([pid]);
    expect(started[0]!.at(-1)).toBe(unlockSocketPath(socket,entry!.sha256));
    expect(started[0]!.join(" ")).toContain(entry!.sha256);
    await vi.waitFor(()=>expect(logs.some(line=>line.includes("background (process, unlocked)"))).toBe(true),{timeout:35000});
    expect(await base.pid!(spec)).not.toBe(pid);
    if(mode==="active"){
      const agent=readFileSync(join(profile,"release-ready"),"utf8");
      const state=JSON.parse(readFileSync(join(profile,"wallet/practice/earn",agent,"state.json"),"utf8"));
      expect(state.submissions.length).toBeGreaterThan(0);
    }
    console.info(JSON.stringify({releaseDesktop:"b3edc281",releaseWallet:"0fbbe0f4",profile:"mainnet",funds:mode==="active"?"local SVM":"offline",mode,stops:stops.length,pinnedStarts:started.length,digest:entry!.sha256}));
  } finally {
    writeFileSync(join(profile,"continue"),"");
    await host?.stop();
    if(await base.running(spec)) await base.stop(spec);
    rmSync(profile,{recursive:true,force:true});
  }
},340000);
