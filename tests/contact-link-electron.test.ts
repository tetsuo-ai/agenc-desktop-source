import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("opens a contact after unlocking Messages and waits for Find account", async () => {
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  const body = html.slice(html.indexOf("<body>"),html.indexOf("<script"));
  const contact = "agenc:river:" + "A".repeat(43);
  const result = await measureInLook(`
    import "./src/renderer/src/messages/messages.css";
    window.measure = async () => {
      document.body.innerHTML = ${JSON.stringify(body)};
      const actions = [];
      let notify;
      window.messages = {
        subscribe(listener) { notify = listener; },
        async request({action}) {
          actions.push(action);
          return {ok:true,inbox:action==="start" ? {state:"locked",mode:"saved"} :
            {state:"open",account:"me",online:true,history:"7",current:null,contacts:[],restored:false}};
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const frame = () => new Promise(resolve=>requestAnimationFrame(resolve));
      await frame();
      notify({contact:${JSON.stringify(contact)}});
      const waiting = document.body.innerText.includes("The contact from your link opens after this.") &&
        !document.body.innerText.includes("river");
      document.querySelector("main form button[type=submit]").click();
      await frame();
      const input = document.querySelector('input[aria-label="Name or account ID"]');
      const find = input?.form?.querySelector('button[type="submit"]');
      return {waiting,actions,value:input?.value,visible:!!input?.getBoundingClientRect().width,
        focused:document.activeElement===input,cursor:input?.selectionStart,
        ready:find?.innerText==="Find account" && !find.disabled};
    };
  `, { dark:"theme-dark tl-look" }, {focused:true});
  expect(result.dark).toEqual({waiting:true,actions:["start","resume"],value:contact,visible:true,focused:true,cursor:0,ready:true});
},20_000);
