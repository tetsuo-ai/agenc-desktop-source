import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { check, privateDirectory } from "./process.js";

export type Manifest = { version:string; files:Record<string,{sha256:string; bytes:number}> };
const nonce = () => randomBytes(12).toString("hex");

// The manifest beside Tor is a receipt, never the source of trust. Check
// the whole loader directory again on every start, including crash retries.
export async function torCommand(folder: string, data: string, socket: string, pin?: Manifest, patient = false) {
  const bad = () => new Error("Cannot verify Tor.");
  if (!pin?.files?.tor || !isAbsolute(folder) || !isAbsolute(data) || /[\r\n]/.test(folder) ||
      /[\r\n]/.test(data) || Buffer.byteLength(socket) >= 104 || dirname(socket) !== data) throw bad();
  const dir = await lstat(folder);
  if (!dir.isDirectory() || dir.mode & 0o022 || await realpath(folder) !== folder) throw bad();
  const receipt = join(folder,"manifest.json");
  const file = await lstat(receipt);
  if (!file.isFile() || file.nlink !== 1 || (file.mode & 0o7777) !== 0o644 || file.size > 64*1024 ||
      await readFile(receipt,"utf8") !== JSON.stringify(pin,null,2)+"\n") throw bad();
  const files = await readdir(folder);
  if (!isDeepStrictEqual(files.sort(), ["manifest.json",...Object.keys(pin.files)].sort())) throw bad();
  for (const [name, entry] of Object.entries(pin.files)) {
    const path = join(folder,name);
    const stat = await lstat(path);
    if (stat.size !== entry.bytes || stat.nlink !== 1 || (stat.mode & 0o7777) !== (name === "tor" ? 0o755 : 0o644))
      throw bad();
    await check(path,entry.sha256,name === "tor");
  }
  if (await realpath(dirname(data)) !== dirname(data)) throw bad();
  await privateDirectory(data);
  const env: NodeJS.ProcessEnv = { HOME:data, PATH:"/usr/bin:/bin" };
  if (process.platform === "linux") env.LD_LIBRARY_PATH = "$ORIGIN";
  // No system defaults or torrc. The only config input is empty stdin.
  // Until Tor has learned how fast circuits are here, it waits a minute for each. One that hangs would hold
  // up the first connection. This changes only the first value. A slow network needs Tor's own one.
  const args = [
    "--defaults-torrc", join(data,nonce()), "-f", "-",
    "--DataDirectory", data, "--ClientOnly", "1", "--SafeLogging", "1", "--AvoidDiskWrites", "1",
    ...(patient ? [] : ["--CircuitBuildTimeout", "5"]),
    "--SocksPort", "unix:"+JSON.stringify(socket)+" OnionTrafficOnly IsolateSOCKSAuth",
    "--__OwningControllerProcess", String(process.pid), "--Log", "notice stdout",
  ];
  return {file:join(folder,"tor"),args,env};
}

export function launchTor({file,args,env}: Awaited<ReturnType<typeof torCommand>>) {
  return spawn(file,args,{cwd:env.HOME,env,stdio:["ignore","pipe","ignore"],shell:false});
}
