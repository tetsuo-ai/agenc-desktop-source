// Start the released Desktop host and leave its real background service running.
import {writeFileSync} from "node:fs";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
const [module, profile, wallet, mode] = process.argv.slice(2);
const {MarketHost,processManager} = await import(pathToFileURL(module).href);
const manager = processManager();
const gate = join(profile,"continue"), entered = join(profile,"working");
const command = 'const fs=require("node:fs");fs.writeFileSync(process.argv[1],"");const t=setInterval(()=>{if(fs.existsSync(process.argv[2])){clearInterval(t);process.stdout.write("Welcome to the neighbourhood!");}},50);';
const executor = {argv:[process.execPath,"-e",command,entered,gate,"{prompt}"],mode:"sandboxed",envAllowlist:[],
  timeoutMs:280000,readiness:{argv:[process.execPath,"-e","process.exit(0)"],timeoutMs:3000}};
const host = new MarketHost({
  userDataPath:profile, resolveNode:()=>process.execPath,resolveService:()=>({kind:"checkout",file:wallet}),
  unlockSecret:()=>Buffer.alloc(32,17),rpcUrl:()=>"http://127.0.0.1:9",
  serviceEnv:()=>({PATH:process.env.PATH,HOME:profile,TMPDIR:process.env.TMPDIR}),
  background:()=>({...manager,start:async spec=>{
    writeFileSync(join(profile,"release-command.json"),JSON.stringify(spec.command));
    const argv=[...spec.command];
    // Keep the released mainnet profile and reconnect protocol. Use local SVM funds for the active job.
    if(mode==="active") argv[argv.indexOf("--network")+1]="sandbox";
    await manager.start({...spec,command:argv});
  }}),backgroundAllowed:network=>network==="mainnet", realMoneyEarning:()=>"open",
  earnExecutor:()=>executor,hasJobRoom:()=>true,onState:()=>{},onEvent:()=>{},log:line=>console.error(line),
});
await host.ensureStarted();
if(host.state.status!=="ready") throw new Error(JSON.stringify(host.state));
if(mode==="active"){
  const agentId=host.state.agentId, offer=await host.earnQuote({agentId});
  if(!offer.ok) throw new Error(offer.error.message);
  if(offer.quote.requiresApproval && !(await host.approveEarnFunding(offer.quote.quoteId)).ok) throw new Error("Practice funding refused.");
  const earn=await host.call("earn.set",{agentId,enabled:true,minPayCents:1});
  if(!earn.ok) throw new Error(earn.error.message);
}
writeFileSync(join(profile,"release-ready"),host.state.agentId);
process.exit(0);
