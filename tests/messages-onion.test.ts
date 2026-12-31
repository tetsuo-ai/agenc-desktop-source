import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { listen } from "../src/main/messages/forwarder.js";
import { ManagedInbox } from "../src/main/messages/managed.js";
import { start, type Route, type Session } from "../src/main/messages/process.js";
import { readRelay, type InboxSetup } from "../src/main/messages/route.js";
import { Vault } from "../src/main/messages/vault.js";

vi.mock("electron", () => {
  const parent = {isDestroyed:()=>false};
  return { BrowserWindow:{getFocusedWindow:()=>parent}, dialog:{showMessageBox:async()=>({response:1})},
    systemPreferences:{canPromptTouchID:()=>false} };
});
vi.mock("../src/main/secureStorage.js", () => ({secureStorage:{
  isEncryptionAvailable:()=>true, encryptString:(s:string)=>Buffer.from(s), decryptString:(b:Buffer)=>b.toString(),
}}));

const name = "aaaqeayeaudaocajbifqydiob4ibceqtcqkrmfyydenbwha5dyp3kead.onion";
const connect = Buffer.concat([Buffer.from([5,1,0,3,62]),Buffer.from(name),Buffer.from([1,187])]);
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const binary = join(process.env.JOB ?? ".","helper/arc");
const cleanup: Array<()=>void> = [];
afterEach(()=>{ for (const fn of cleanup.splice(0).reverse()) fn(); });

// No outside addresses. A direct dial has its own listener and counter.
// The other listener plays Tor on a Unix socket and never forwards traffic.
async function network(refuse = false) {
  const path = realpathSync(mkdtempSync(join(tmpdir(),"onion-")));
  cleanup.push(()=>rmSync(path,{recursive:true,force:true}));
  const socket = join(path,"s");
  let direct = 0;
  const trap = createServer(c=>{ direct++; c.destroy(); });
  cleanup.push(()=>trap.close());
  trap.listen(0,"127.0.0.1");
  await once(trap,"listening");
  const port = (trap.address() as AddressInfo).port;
  const old = readFileSync("packaging/messages-relay.txt","utf8").trim()
    .replace(/^onion-.*\n/gm,"").replace(/^dns-endpoint=.+/m,"dns-endpoint=127.0.0.1:"+port);
  const relay = old.replace("account-service-public-key","onion-endpoint="+name+":443\nonion-tls-spki-sha256="+"A".repeat(43)+"\naccount-service-public-key");
  writeFileSync(join(path,"relay.txt"),relay,{mode:0o600});
  const requests: Buffer[] = [];
  const sockets = new Set<Socket>();
  const tor = createServer(c=>{
    sockets.add(c);
    c.on("close",()=>sockets.delete(c));
    c.on("error",()=>{});
    let stage = 0, bytes = Buffer.alloc(0);
    c.on("data",chunk=>{
      bytes = Buffer.concat([bytes,chunk]);
      if (stage === 0 && bytes.length >= 3) {
        expect(bytes).toEqual(Buffer.from([5,1,2]));
        c.write(Buffer.from([5,2]));
      } else if (stage === 1 && bytes.length >= 67) {
        expect([bytes[0],bytes[1],bytes[34]]).toEqual([1,32,32]);
        c.write(Buffer.from([1,0]));
      } else if (stage === 2 && bytes.length >= connect.length) {
        requests.push(bytes);
        c.end(Buffer.from([5,refuse ? 5 : 0,0,1,0,0,0,0,0,0]));
      } else return;
      bytes = Buffer.alloc(0);
      stage++;
    });
  });
  cleanup.push(()=>{ tor.close(); for (const c of sockets) c.destroy(); });
  tor.listen(socket);
  await once(tor,"listening");
  const pins = {arc:"",descriptor:hash(relay)};
  const parsed = readRelay(path,pins.descriptor);
  let gate = await listen(parsed.onion!,socket);
  cleanup.push(()=>gate.close());
  const setup: InboxSetup = {path,home:join(path,"private-messages",parsed.previous!),pins,
    previous:parsed.previous,relay,route:()=>`onion:127.0.0.1:${gate.port}`};
  const rotate = async()=>{
    const old = gate;
    gate = await listen(parsed.onion!,socket);
    old.close();
  };
  const check = () => {
    expect(direct).toBe(0);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) expect(request).toEqual(connect);
  };
  return {setup,old,relay,port,rotate,requests,check};
}

it.skipIf(!existsSync(binary))("the shipped ARC only tries SOCKS for signup, sign-in and connection attempts",async()=>{
  const n = await network(true);
  copyFileSync(binary,join(n.setup.path,"arc"));
  n.setup.pins.arc = hash(readFileSync(binary));
  for (const method of ["create_account","recover_with_password","connect","stay_connected"] as const) {
    const setup = {...n.setup, home:join(n.setup.path,"private-messages",method)};
    const before = n.requests.length;
    const arc = await start(setup,"temporary test phrase",true,new AbortController().signal,()=>{},await setup.route());
    try {
      const credentials = {name:"river27",password:"z".repeat(43)};
      void arc.call(method,method === "connect" || method === "stay_connected" ? {} :
        {credentials,device_name:"Desktop"}).catch(()=>{});
      await vi.waitFor(()=>expect(n.requests.length).toBeGreaterThan(before),{timeout:5000});
      n.check();
    } finally { arc.stop(); await arc.exited; }
    await n.rotate();
  }
});

// Exercise every Desktop entry point even though the stand-in cannot log
// in to the relay. The ARC double dials only the route in its saved settings.
it.each(["signup","recover","upgrade"])("keeps the direct count zero through %s, sleep, crashes and deletion",async action=>{
  const n = await network();
  const {setup} = n;
  mkdirSync(setup.home,{recursive:true,mode:0o700});
  const vault = new Vault(setup);
  const id = "a_"+"X".repeat(22), peer = "a_"+"Y".repeat(22);
  const account = {id,login_name:"river27",is_removed:false};
  let mine = action === "upgrade" ? account : null;
  let saved = {route:"direct" as Route,relay:n.old};
  const profile = () => {
    mkdirSync(join(setup.home,"inbox"),{mode:0o700});
    writeFileSync(join(setup.home,"inbox","key"),"test");
  };
  if (mine) {
    profile();
    new Vault({...setup,pins:{...setup.pins,descriptor:hash(n.old)}}).write({
      owner:id,pending:"ready",name:"river27",local:"local test passphrase",password:"z".repeat(43),
      locked:false,discoverable:false,peers:{},
    },true);
  }
  let offline = false, delivered = 0, queued = 0, sends = 0, deleting = false;
  const dial = async () => {
    const direct = saved.route === "direct";
    const c = createConnection(direct ? n.port : Number(saved.route.split(":")[2]),"127.0.0.1");
    c.setTimeout(3000,()=>c.destroy());
    try {
      await once(c,"connect");
      if (direct) { await once(c,"close"); return; }
      c.write(Buffer.concat([Buffer.from([5,1,0]),connect]));
      const parts: Buffer[] = [];
      for await (const part of c) parts.push(part);
      expect(Buffer.concat(parts)).toEqual(Buffer.from([5,0,5,0,0,1,0,0,0,0,0,0]));
      if (!offline) { delivered += queued; queued = 0; }
    } finally { c.destroy(); }
  };
  let crash!:()=>void;
  const launch: typeof start = async (_s,_pass,create,abort,notify,route) => {
    if (create) { profile(); saved={route:route!,relay:n.relay}; }
    crash = ()=>notify("closed");
    const call: Session["call"] = async (m,args)=>{
      abort.throwIfAborted();
      if (m === "settings") return {...saved};
      if (m === "change_settings") { saved=args!.settings as typeof saved; return null; }
      if (m === "account") return mine;
      if (m === "status") return deleting ? {status:"off",error:{code:"LOGIN_REFUSED",retry:"never"}} :
        offline ? {status:"waiting"} : {status:"online",has_chats:true};
      if (m === "retention") return {retention:"forever"};
      const chat = {with:{person:peer},id:1,state:"active",hold:offline?"offline":null,unread:0,waiting:queued};
      if (m === "chats") return [chat];
      if (m === "chat") return chat;
      if (m === "person") return {account:peer,has_new_identity:false,is_verified:true,safety_number:"12345 67890 12345"};
      if (m === "messages") return [];
      if (m === "send") { sends++; queued++; return {message:1}; }
      if (["create_account","recover_with_password","connect","stay_connected","delete_account"].includes(m)) {
        await dial();
        if (m === "create_account" || m === "recover_with_password") mine = account;
      }
      return null;
    };
    return {call,stop:()=>{},idle:true};
  };
  const open = ()=>{
    const h = new ManagedInbox(setup,vi.fn(),()=>true,launch,vault,async()=>{});
    cleanup.push(()=>h.dispose());
    return h;
  };
  const host = open();
  expect(host.idle).toBe(false);
  if (mine) await host.resume();
  else expect(await host.handle({action,name:"river27",password:"z".repeat(43)})).toMatchObject({ok:true,inbox:{state:"open"}});
  await vi.waitFor(()=>expect(host.idle).toBe(true));
  n.check();
  offline=true;
  const enter = {action:"show",chat:1};
  expect(await host.handle(enter)).toMatchObject({ok:true,inbox:{online:false}});
  expect(await host.handle({action:"send",chat:1,account:peer,text:"later"})).toMatchObject({ok:true});
  expect([queued,delivered,sends]).toEqual([1,0,1]);
  offline=false;
  for (const interrupt of [()=>host.pause(),()=>crash()]) {
    const before = n.requests.length;
    interrupt();
    expect(host.idle).toBe(false);
    await n.rotate();
    await host.resume();
    expect(n.requests.length).toBeGreaterThan(before);
    expect([queued,delivered,sends]).toEqual([0,1,1]);
    n.check();
  }
  host.dispose();
  await n.rotate();
  const before = n.requests.length;
  const next = open();
  if (action === "upgrade") { vault.beginDeletion(); deleting = true; }
  await next.resume();
  if (!deleting) {
    const removing = next.handle({action:"delete",account:id});
    expect(next.idle).toBe(false);
    expect(await removing).toMatchObject({ok:true,inbox:{mode:"new"}});
  }
  expect(next.idle).toBe(false);
  expect(n.requests.length).toBeGreaterThanOrEqual(before+2);
  expect(vault.exists()).toBe(false);
  n.check();
});
