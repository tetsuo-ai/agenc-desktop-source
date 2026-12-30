import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { start, type Session, type Route } from "./process.js";
import { checkRoute, readRelay } from "./route.js";

const arc = join(process.env.JOB ?? ".", "helper/arc");
const root = () => realpathSync(mkdtempSync(join(tmpdir(),"arc-route-")));
const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const onion = "aaaqeayeaudaocajbifqydiob4ibceqtcqkrmfyydenbwha5dyp3kead.onion";
const old = readFileSync("packaging/messages-relay.txt","utf8").trim()
  .replace(/^onion-.*\n/gm,"").replace(/^dns-endpoint=.+/m,"dns-endpoint=127.0.0.1:61000");
const relay = old.replace("account-service-public-key", "onion-endpoint="+onion+":443\nonion-tls-spki-sha256="+"A".repeat(43)+"\naccount-service-public-key");
let path: string;
afterEach(() => { if (path) rmSync(path,{recursive:true,force:true}); });

it("keeps the previous profile only for the exact addition of the two pinned lines", () => {
  path = root();
  const read = (text: string, pin = hash(text)) => {
    writeFileSync(join(path,"relay.txt"),text,{mode:0o600});
    return readRelay(path, pin);
  };
  expect(read(relay)).toEqual({ text:relay, previous:hash(old), onion:{ name:onion,port:443 } });
  expect(read(relay.replace(/(dns-tls-.*\n)(onion-.*\nonion-.*\n)/, "$2$1")).onion).toBeUndefined();
  expect(read(old).onion).toBeUndefined();
  expect(read(relay, hash(old)).onion).toBeUndefined();
  expect(read(relay.replace(":443",":0")).onion).toBeUndefined();
  expect(read(relay.replace(":443",":65536")).onion).toBeUndefined();
  expect(read(relay.replace(/onion-tls-.+\n/,"")).onion).toBeUndefined();
  expect(read(relay.replace(":61000",":62000")).previous).not.toEqual(hash(old));
});

it.each(["other relay","other route","wrong port","wrong readback"])("refuses %s before asking ARC to connect",async reason => {
  const call = vi.fn<Session["call"]>().mockResolvedValueOnce({
    relay:reason === "other relay" ? "other" : old,route:reason === "other route" ? "tor" : "direct",
  }).mockResolvedValueOnce(null).mockResolvedValueOnce({
    relay:reason === "wrong readback" ? old : relay, route:reason === "wrong port" ? "onion:127.0.0.1:42" : "onion:127.0.0.1:43",
  });
  const setup = {path:"",home:"",pins:{arc:"",descriptor:hash(relay)},previous:hash(old),relay};
  await expect(checkRoute({call},setup,"onion:127.0.0.1:43",false)).rejects.toThrow();
  expect(call.mock.calls.map(([m])=>m)).toEqual(reason.startsWith("other") ? ["settings"] : ["settings","change_settings","settings"]);
});

it.skipIf(!existsSync(arc))("migrates the shipped ARC profile offline and reads back the new route across restarts",async () => {
  path = root();
  copyFileSync(arc,join(path,"arc"));
  const home = join(path,"private-messages",hash(old));
  let saved: unknown;
  const pins = { arc:hash(readFileSync(arc)),descriptor:hash(old) };
  for (const [i,route] of (["direct","onion:127.0.0.1:49123","onion:127.0.0.1:49124","direct"] as Route[]).entries()) {
    const text = i ? relay : old;
    writeFileSync(join(path,"relay.txt"),text,{mode:0o600});
    const setup = { path,home,pins:{...pins,descriptor:hash(text)},previous:hash(old),relay:text,directAllowed:()=>route==="direct" };
    const session = await start(setup,"temporary test phrase",!i,new AbortController().signal,()=>{},route);
    try {
      if (i) expect(await session.call("settings")).toEqual(saved);
      await checkRoute(session,setup,route,!i);
      saved = await session.call("settings");
      expect(saved).toMatchObject({route,relay:text+"\n"});
    } finally { session.stop(); await session.exited; }
  }
});
