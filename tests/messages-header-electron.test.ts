import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("keeps the chat and window tools on one row with either sidebar position", async () => {
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  const result = await measureInLook(String.raw`
    import "./src/renderer/src/messages/messages.css";
    window.measure = async () => {
      document.body.innerHTML = ${JSON.stringify(body)};
      const root = document.documentElement;
      const chat = {chat:1, account:"peer", name:"A long contact name ".repeat(10), unread:0,
        waiting:0, verified:true, safety:"123", changed:false, stopped:"", checkingDevice:false, lines:[]};
      window.messages = {
        subscribe() {},
        async request() { return {ok:true, inbox:{state:"open",account:"me",online:true,history:"7",
          current:chat,contacts:[chat],restored:false}}; }
      };
      await import("./src/renderer/src/messages/index.ts");
      await new Promise(resolve => requestAnimationFrame(resolve));
      const box = s => document.querySelector(s).getBoundingClientRect();
      let count = 0;
      for (const platform of ["mac","fullscreen","linux"]) {
        for (const zoom of [.8, 1, 1.4]) {
          root.toggleAttribute("data-traffic-lights",platform==="mac");
          root.toggleAttribute("data-window-buttons",platform==="linux");
          root.style.setProperty("--strip-height",44 / zoom + "px");
          root.style.setProperty("--strip-padding",8 / zoom + "px");
          root.style.setProperty("--light-space",82 / zoom + "px");
          let x;
          for (const collapsed of [false,true,false]) {
            if (collapsed) root.dataset.navigation = "show";
            else delete root.dataset.navigation;
            const tools = [".title-person",".chat-title .tool:not([hidden])",".toggle-list"];
            if (collapsed) tools.unshift("#show-sidebar");
            if (platform === "linux") tools.push("#minimize","#close");
            let right = collapsed && platform === "mac" ? 81 / zoom : 0;
            for (const tool of tools) {
              const b = box(tool);
              if (!b.width || b.left < right || Math.abs((b.y + b.height / 2) * zoom - 26) > .3) return tool;
              right = b.right;
            }
            const toggle = box(".toggle-list");
            if (x != null && x !== toggle.x) return "right tools moved";
            if (Math.abs(box(".pane").top * zoom - 44) > .3) return "extra title row";
            if (box("#window-navigation").width > 0 !== collapsed) return "wrong toggle";
            x = toggle.x;
            count++;
          }
        }
      }
      return count;
    };
  `, { dark: "theme-dark tl-look" });
  expect(result.dark).toBe(27);
}, 20_000);

it("never leaves a wide window without its conversations beside a page without a chat", async () => {
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  const result = await measureInLook(String.raw`
    import "./src/renderer/src/messages/messages.css";
    window.measure = async () => {
      document.body.innerHTML = ${JSON.stringify(body)};
      const person = {chat:1, account:"peer", name:"Ana", unread:0,
        waiting:0, verified:true, safety:"123", changed:false, stopped:"", checkingDevice:false, lines:[]};
      window.messages = {
        subscribe() {},
        async request() { return {ok:true, inbox:{state:"open",account:"me",online:true,history:"7",
          current:null,contacts:[person],restored:false}}; }
      };
      await import("./src/renderer/src/messages/index.ts");
      await new Promise(resolve => requestAnimationFrame(resolve));
      const width = s => Math.round(document.querySelector(s).getBoundingClientRect().width);
      const seen = [innerWidth > 680, width("aside") > 150, width(".hide-list")];
      // A narrow window hid the list, then somebody made it wide.
      document.querySelector(".hide-list").click();
      return [...seen, width("aside") > 150];
    };
  `, { dark: "theme-dark tl-look" });
  expect(result.dark).toEqual([true, true, 0, true]);
}, 20_000);

it("gives the native pane the same top edge when the shell adds its sidebar toggle", async () => {
  const result = await measureInLook(String.raw`
    import React from "react";
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { MessagesPanel } from "./src/renderer/src/components/MessagesPanel.tsx";
    window.measure = async () => {
      const root = createRoot(document.getElementById("root"));
      const seen = [];
      window.agenc.openMessages = async box => {
        if (box) seen.push([box.navigation, Math.round(box.y), Math.round(box.height)]);
        return true;
      };
      for (const hidden of [false,true,false]) {
        flushSync(() => root.render(
          <div className={hidden ? "app sidebar-hidden" : "app"}>
            <div style={{position:"fixed",inset:0,display:"flex",flexDirection:"column"}}>
              <div className="topbar" style={{height:44,flex:"none"}}>
                {hidden && <button className="sidebar-reveal" />}
              </div>
              <MessagesPanel/>
            </div>
          </div>
        ));
        await Promise.all(document.querySelector(".app").getAnimations().map(anim => anim.finished));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      }
      root.unmount();
      return seen.map(([nav,top,height]) => [nav,top,height===window.innerHeight]);
    };
  `, { dark: "theme-dark tl-look platform-mac" });
  expect(result.dark).toEqual([["none", 0, true], ["show", 0, true], ["none", 0, true]]);
}, 20_000);

it.each(["theme-dark tl-look", "tl-look"])("shows the note after a block in the quiet colour and a failure in the colour of an error (%s)", async (look) => {
  const html = readFileSync(new URL("../src/renderer/messages.html", import.meta.url), "utf8");
  const body = html.slice(html.indexOf("<body>") + 6, html.indexOf("<script"));
  const result = await measureInLook(String.raw`
    import "./src/renderer/src/messages/messages.css";
    window.measure = async () => {
      document.body.innerHTML = ${JSON.stringify(body)};
      document.hasFocus = () => true;
      const chat = {chat:1, account:"peer", name:"Nina", unread:0, waiting:0, request:true, verified:false,
        safety:"123", changed:false, stopped:"", checkingDevice:false, lines:[]};
      const inbox = {state:"open",account:"me",online:true,history:"7",current:chat,contacts:[chat],restored:false};
      window.messages = {
        subscribe() {},
        async request(r) {
          if (r.action === "block") return {ok:true, inbox:{...inbox, current:null, contacts:[],
            blocked:[{account:"peer"}], notice:"Contact blocked. One message had already left."}};
          return {ok:true, inbox};
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = async (ready) => { for (let i = 0; i < 100 && !ready(); i++) await new Promise(r => setTimeout(r, 20)); };
      const button = (words) => [...document.querySelectorAll("button")].find(b => b.textContent.trim() === words);
      await wait(() => button("Block"));
      button("Block").click();
      await wait(() => document.querySelector(".error")?.textContent);
      const note = document.querySelector(".error"), probe = document.body.appendChild(document.createElement("i"));
      probe.style.color = "var(--dim)";
      const quiet = getComputedStyle(probe).color, shown = getComputedStyle(note).color, words = note.textContent;
      const place = !!note.closest(".setup-controls"), ground = getComputedStyle(note).backgroundColor;
      note.removeAttribute("data-quiet");
      return { words, place, quiet: shown === quiet, clear: ground === "rgba(0, 0, 0, 0)", error: getComputedStyle(note).color !== quiet };
    };
  `, { dark: look });
  expect(result.dark).toEqual({ words: "Contact blocked. One message had already left.", place: true, quiet: true, clear: true, error: true });
}, 20_000);
