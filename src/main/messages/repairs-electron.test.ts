import { expect, it } from "vitest";
import { measureInLook } from "../../../tests/helpers/look-page.js";

it("keeps the form, row height and order of privacy choices across an outage and an address change", async () => {
  const view = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      let update;
      const chat = { chat:1, account:"peer", name:"River", safety:"123", unread:0, waiting:0,
        verified:true, changed:false, checkingDevice:false, stopped:"", readThrough:null, lines:[] };
      const inbox = { state:"open", account:"me", history:"forever", current:chat, contacts:[chat],
        online:true, restored:false, conversations:[{ account:"peer", chat:1, agent:"AgenC", stopId:3 }] };
      window.messages = {
        subscribe(f) { update = f; },
        async request() { return structuredClone({ ok:true, inbox }); },
        async connection() { update("address","me"); return true; }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = () => new Promise(resolve => setTimeout(resolve,350));
      const q = s => document.querySelector(s);
      const choices = () => {
        const [a,b] = document.querySelectorAll(".account-settings [aria-pressed]");
        const one = a.getBoundingClientRect(), two = b.getBoundingClientRect();
        return a.textContent === "Everyone" && b.textContent === "Only my contacts" &&
          one.width > 0 && one.left === two.left && one.bottom < two.top && one.width === two.width;
      };
      await wait();
      q('[aria-label="New conversation"]').click();
      const field = q(".setup-field input");
      field.value = "river";
      field.dispatchEvent(new Event("input"));
      update({ connection:"away" });
      [...document.querySelectorAll("button")].find(b => b.textContent === "Connection settings").click();
      await wait();
      const first = choices();
      const height = () => q(".agent-conversation").getBoundingClientRect().height;
      const before = height();
      q(".address-choice [role=switch]").click();
      await wait();
      const steady = Math.abs(before-height()) < 1;
      update({ connection:"direct" });
      update("address-ready");
      await wait();
      chat.name = "Brook";
      update("changed");
      await wait();
      const kept = field.isConnected && field.value === "river" && choices();
      update("settings");
      await wait();
      return { steady, first, kept, second:choices() };
    };
  `, { dark:"theme-dark tl-motion tl-look" }, { focused:true });
  expect(view.dark).toEqual({ steady:true, first:true, kept:true, second:true });
}, 30_000);

it("gives a queued bubble its natural width after a canceled animation and reserves the frame for Tab", async () => {
  const view = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      let update;
      const lines = ["sent","queued"].map((state,id) => ({ id:id+1, state, time:"2026-03-20T09:10:11Z", mine:true, text:"hi" }));
      const chat = { chat:1, account:"peer", name:"River", safety:"123", unread:0, waiting:0,
        verified:true, changed:false, checkingDevice:false, stopped:"", readThrough:null, lines };
      window.messages = {
        subscribe(f) { update = f; },
        async request() { return structuredClone({ ok:true, inbox:{ state:"open", account:"me", history:"forever",
          current:chat, contacts:[chat], online:false, restored:false } }); }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
      const q = s => document.querySelector(s);
      await wait(300);
      const [a,b] = document.querySelectorAll(".bubble");
      const label = b.querySelector(".stamp span");
      const width = n => n.getBoundingClientRect().width;
      const wide = width(b) > width(a);
      label.style.animation = "none";
      lines[1].state = "sent";
      update("changed");
      await wait(650);
      const settled = width(a) === width(b) && !label.style.minWidth;
      chat.request = true;
      update("changed");
      await wait(200);
      q(".details-trigger").click();
      window.dispatchEvent(new KeyboardEvent("keydown", { key:"Escape", cancelable:true }));
      const list = q(".lines");
      const returned = document.activeElement === list && getComputedStyle(list).outlineStyle === "none";
      q(".details-trigger").focus();
      list.focus({focusVisible:true});
      return { wide, settled, returned, frame:getComputedStyle(list).outlineStyle };
    };
  `, { dark:"theme-dark tl-motion tl-look" }, { focused:true });
  expect(view.dark).toEqual({ wide:true, settled:true, returned:true, frame:"solid" });
}, 30_000);
