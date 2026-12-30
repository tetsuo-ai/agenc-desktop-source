import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { readHidden, saveHidden } from "./preferences.js";
import { torCommand, type Manifest } from "./tor.js";

vi.mock("../secureStorage.js",()=>({secureStorage:{
  isEncryptionAvailable:()=>true,
  encryptString:(text:string)=>Buffer.from(text).reverse(),
  decryptString:(bytes:Buffer)=>Buffer.from(bytes).reverse().toString(),
}}));

const source = join(process.env.JOB ?? ".", "tor");
const clean: string[] = [];
afterEach(()=>{ for (const dir of clean.splice(0)) rmSync(dir,{recursive:true,force:true}); });

function fixture(shipped = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"tor test ")));
  clean.push(root);
  const dir = join(root,"agenc-tor"), data = join(root,"data"), socket = join(data,"s");
  mkdirSync(dir,{mode:0o755});
  const manifest: Manifest = { version:"0.4.9.18",files:{} };
  const names = shipped ? readdirSync(source) : ["tor","libssl.so.3"];
  for (const name of [...names,"LICENSES.txt"]) {
    const file = join(dir,name);
    if (shipped && name !== "LICENSES.txt") copyFileSync(join(source,name),file);
    else writeFileSync(file,"test "+name,{mode:0o700});
    chmodSync(file,name === "tor" ? 0o755 : 0o644);
    const bytes = readFileSync(file);
    manifest.files[name] = {sha256:createHash("sha256").update(bytes).digest("hex"),bytes:bytes.length};
  }
  const pin = structuredClone(manifest);
  const save = () => writeFileSync(join(dir,"manifest.json"),JSON.stringify(manifest,null,2)+"\n",{mode:0o644});
  save();
  return {dir,root,data,socket,pin,manifest,save,command:(patient?:boolean)=>torCommand(dir,data,socket,pin,patient)};
}

it("only honors a complete private opt-out file and never follows a link", () => {
  const {root} = fixture();
  const file = join(root,"choice");
  expect(readHidden(file)).toBe(true);
  saveHidden(file,false);
  expect(readHidden(file)).toBe(false);
  const linked = join(root,"linked");
  symlinkSync(file,linked);
  expect(readHidden(linked)).toBe(true);
  chmodSync(file,0o644);
  expect(readHidden(file)).toBe(true);
  saveHidden(file,false);
  writeFileSync(file,"false");
  expect(readHidden(file)).toBe(true);
  saveHidden(file,true);
  expect(readHidden(file)).toBe(true);
});

it.each(["program","library","manifest","both","extra","link","writable","data link","unknown build","hard link","wrong mode","receipt format"])(
  "refuses a changed Tor bundle or unsafe folder (%s)", async problem => {
    const f = fixture();
    const file = join(f.dir,"tor");
    if (problem === "program") writeFileSync(file,"bad");
    if (problem === "library") writeFileSync(join(f.dir,"libssl.so.3"),"bad");
    if (problem === "manifest") { f.manifest.version = "0.4.1"; f.save(); }
    if (problem === "both") {
      writeFileSync(file,"bad");
      f.manifest.files.tor = {bytes:3,sha256:createHash("sha256").update("bad").digest("hex")};
      f.save();
    }
    if (problem === "extra") writeFileSync(join(f.dir,"libextra.so"),"extra");
    if (problem === "link") {
      const other = join(f.root,"other");
      copyFileSync(file,other); rmSync(file); symlinkSync(other,file);
    }
    if (problem === "writable") chmodSync(file,0o777);
    if (problem === "data link") symlinkSync(f.root,f.data);
    if (problem === "hard link") linkSync(file,join(f.root,"other"));
    if (problem === "wrong mode") chmodSync(file,0o711);
    if (problem === "receipt format") writeFileSync(join(f.dir,"manifest.json"),JSON.stringify(f.manifest));
    if (problem === "unknown build") f.pin.files = {};
    await expect(f.command()).rejects.toThrow();
  });

it("runs only the packaged program with private settings and no inherited environment", async () => {
  const f = fixture();
  const {file,args,env} = await f.command();
  expect(file).toBe(join(f.dir,"tor"));
  expect(lstatSync(f.data).mode & 0o777).toBe(0o700);
  expect(Object.keys(env).sort()).toEqual(process.platform === "linux" ? ["HOME","LD_LIBRARY_PATH","PATH"] : ["HOME","PATH"]);
  expect(env.LD_LIBRARY_PATH).toBe(process.platform === "linux" ? "$ORIGIN" : undefined);
  expect(env.HOME).toBe(f.data);
  const arg = (key: string) => args[args.indexOf(key)+1];
  expect(arg("-f")).toBe("-");
  expect(arg("--defaults-torrc")).toContain(f.data);
  expect(arg("--__OwningControllerProcess")).toBe(String(process.pid));
  expect(arg("--SocksPort")).toBe('unix:"'+f.socket+'" OnionTrafficOnly IsolateSOCKSAuth');
  expect(args.filter(x=>x==="--SocksPort")).toHaveLength(1);
  for (const flag of ["ClientOnly","SafeLogging","AvoidDiskWrites"]) expect(arg("--"+flag)).toBe("1");
  expect(arg("--CircuitBuildTimeout")).toBe("5");
  const patient = await f.command(true);
  expect(patient.args).toEqual(args.filter((x,i)=>x !== "--CircuitBuildTimeout" && args[i-1] !== "--CircuitBuildTimeout")
    .map((x,i)=>i === 1 ? patient.args[1] : x));
});

it.skipIf(!existsSync(join(source,"tor")))("verifies the supplied Tor config and exits on shutdown or loss of the owner, offline", async () => {
  const f = fixture(true);
  const {file,args,env} = await f.command();
  const run = (options: string[]) => spawn(file,options,{cwd:f.data,env,stdio:["ignore","pipe","ignore"]});
  const check = run(["--verify-config",...args]);
  check.stdout.resume();
  expect((await once(check,"close"))[0]).toBe(0);
  for (const crash of [false,true]) {
    const owner = spawn(process.execPath,["-e","process.stdin.resume()"],{stdio:["pipe","ignore","ignore"]});
    const command = [...args,"--DisableNetwork","1"];
    command[args.indexOf("--__OwningControllerProcess")+1]=String(owner.pid);
    const child = run(command);
    let output = "";
    child.stdout.on("data",chunk => { output += chunk; });
    try {
      await vi.waitFor(()=>expect(output).toContain("Bootstrapped 0%"),{timeout:5000});
      if (crash) owner.kill("SIGKILL");
      else child.kill("SIGTERM");
      await vi.waitFor(()=>expect(child.exitCode).toBe(0),{timeout:25_000,interval:100});
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) owner.kill();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }
}, 40_000);
