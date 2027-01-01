import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { readContactText } from "../src/main/messages/contactCode.js";
import { captureLaunchSnapshot, refusedSwitch } from "../src/main/launchSnapshot.js";
import { hostedMarketLaunch } from "../src/main/hostedMarketLaunch.js";
import { hideCredentials } from "../src/main/logRedaction.js";

const code = "-_".repeat(21) + "8";
const tail = "River_2:" + code;
const address = "agenc:" + tail;
const prefix = "https://agenc.ag/chat#";
const link = prefix + tail;
it("round trips both spellings without folding the name or code", async () => {
  const { contactLink, contactAddress } = await import("../src/shared/contactLink.js");
  const value = {name:"River_2",code};
  expect(contactLink(value)).toBe(link);
  expect(contactAddress(value)).toBe(address);
  for (const text of [link, prefix+"River_2%3A"+code, address, " \n"+address+"\r ", " "+link+" \r\n"])
    expect(readContactText(text)).toEqual(value);
  for (const last of "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-") {
    const read = () => readContactText(link.slice(0,-1)+last);
    if ("AEIMQUYcgkosw048".includes(last)) expect(read().code.at(-1)).toBe(last);
    else expect(read).toThrow();
  }
});

it("rejects incomplete or noncanonical contact links", async () => {
  const { parseContactLink } = await import("../src/shared/contactLink.js");
  const bad = [
    ...["http://agenc.ag/chat#", "https://AGENC.AG/chat#", "https://www.agenc.ag/chat#", "https://agenc.ag./chat#",
      "https://agenc.ag:443/chat#", "https://agenc.ag/chat/#", "https://agenc.ag/chat/more#", "https://agenc.ag/chat##",
      "https://agenc.ag/chat?x#", "https://agenc.ag@elsewhere.test/chat#", "https://user@agenc.ag/chat#",
      "https://agenc.ag.evil/chat#", "https://agenc.ag/../chat#", "https://agenc.ag/chat%23", " "+prefix].map(p=>p+tail),
    ...["=", "x", "#", "?", "/", " ", "\n", "\0", "\u200b"].map(s=>link+s),
    ...["", "ab", "9name", "-name", "a".repeat(33), "Ad_min", "Agen-C123", "supp_ort", "éva", "ri ver"].map(n=>prefix+n+":"+code),
    link.slice(0,-1), link.slice(0,-1)+"B", prefix+"River%253A"+code, prefix+"River::"+code,
    "agenc:River%3A"+code, "agenc://"+tail, "agenc:"+tail+"\n", link.replace("River","%52iver"),
  ];
  for (const text of bad) expect(parseContactLink(text),text).toBeUndefined();
});

it("consumes only whole launch arguments and never replays a contact after an update", async () => {
  const args = ["app","--lang=en","--",address,"--disable-gpu","agenc:--hosted-market"];
  expect(captureLaunchSnapshot(args).argv).toEqual(["app","--lang=en","--","--disable-gpu"]);
  expect(hostedMarketLaunch("linux",args)).toBe(false);
  expect(refusedSwitch(true,[address,"--remote-debugging-port=1"],()=>false)).toBe("remote-debugging-port");
  const { contactLaunch } = await import("../src/main/contactLaunch.js");
  for (const platform of ["linux","win32"] as const) {
    const launch = contactLaunch(new EventEmitter() as Electron.App, platform, args);
    const open = vi.fn();
    launch.ready(open);
    expect(open).toHaveBeenCalledExactlyOnceWith(null);
    expect(launch.second(["app","--foo="+address,"dir/"+address,"prefix "+address])).toBe(false);
    expect(launch.second(["app",address,"--original-process-start-time=1"])).toBe(true);
    expect(open).toHaveBeenLastCalledWith(address);
  }
});

it("keeps only the latest Mac open-url before ready and discards malformed text", async () => {
  const { contactLaunch } = await import("../src/main/contactLaunch.js");
  const app = new EventEmitter(), event = { preventDefault:vi.fn() }, open = vi.fn();
  const launch = contactLaunch(app as Electron.App,"darwin",[]);
  app.emit("open-url",event,"agenc:broken");
  app.emit("open-url",event,address);
  expect(event.preventDefault).toHaveBeenCalledTimes(2);
  launch.ready(open);
  expect(open).toHaveBeenCalledExactlyOnceWith(address);
  app.emit("open-url",event,address+" --hosted-market");
  expect(open).toHaveBeenLastCalledWith(null);
  app.emit("open-url",event,link);
  expect(open).toHaveBeenCalledTimes(2);
});

it("keeps a contact out of diagnostic text", () => {
  expect(hideCredentials(address+" "+link)).not.toContain("River_2");
});
