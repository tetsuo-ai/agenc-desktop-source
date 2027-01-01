import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("returns from Settings with a single account request inside the window after the app slides in", async () => {
  const result = await measureInLook(String.raw`
    import React from "react";
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { MessagesPanel } from "./src/renderer/src/components/MessagesPanel.tsx";
    window.measure = async () => {
      const root = createRoot(document.getElementById("root"));
      const calls = [];
      const intent = { current: true };
      window.agenc.openMessages = async (box, create, theme, settings) => {
        if (!box || !create) return true;
        const inside = box.y >= 0 && box.y + box.height <= innerHeight + 1;
        calls.push({inside, settings});
        return inside;
      };
      const mount = () => flushSync(() => root.render(
        <div className="app" style={{width:"100vw",height:"100vh",display:"grid",gridTemplateColumns:"1fr"}}>
          <MessagesPanel settings={intent}/>
        </div>
      ));
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const settle = async () => {
        const animations = document.querySelector(".app").getAnimations();
        await Promise.all(animations.map(a => a.finished));
        await frame();
      };
      mount();
      await settle();
      flushSync(() => root.render(null));
      mount();
      await settle();
      root.unmount();
      return calls;
    };
  `, { dark: "platform-mac theme-dark tl-motion tl-look" });
  expect(result.dark).toEqual([{ inside: true, settings: true }, { inside: true, settings: false }]);
}, 20_000);

it("keeps the pane until the next page is drawn, and does not send it away when Messages comes back at once", async () => {
  const result = await measureInLook(String.raw`
    import React from "react";
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { MessagesPanel } from "./src/renderer/src/components/MessagesPanel.tsx";
    window.measure = async () => {
      const root = createRoot(document.getElementById("root"));
      const calls = [];
      let frames = 0;
      window.agenc.openMessages = async box => { calls.push(box ? "open" : frames < 2 ? "too early" : "leave"); return true; };
      const count = () => { frames++; requestAnimationFrame(count); };
      requestAnimationFrame(count);
      const draw = page => { frames = 0; flushSync(() => root.render(
        <div style={{width:"100vw",height:"100vh",display:"grid"}}>{page}</div>
      )); };
      const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); };
      draw(<MessagesPanel/>);
      await settle();
      draw(<p>Market</p>);
      draw(<MessagesPanel/>);
      await settle();
      draw(<p>Market</p>);
      await settle();
      return calls;
    };
  `, { dark: "theme-dark tl-look" });
  expect(result.dark).toEqual(["open", "open", "leave"]);
}, 20_000);

it("keeps the address switch at the same height through a connection change", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      document.documentElement.dataset.messagesTheme = "dark";
      let update;
      window.messages = {
        subscribe(f) { update = f; },
        async request() { return { ok: true, inbox: { state: "open", account: "me", online: true, managed: true,
          history: "forever", current: null, contacts: [], restored: false,
          blocked: Array.from({length: 15}, (_, i) => ({account: "blocked" + i})) } }; },
        async connection() { update("address", "me"); update({ connection: "connecting" }); return true; }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = () => new Promise(done => setTimeout(done, 350));
      const button = () => document.querySelector(".address-choice [role=switch]");
      await wait();
      update({ connection: "ready" });
      update("settings");
      await wait();
      document.querySelector(".pane").scrollTop = 80;
      const original = button();
      const before = original.getBoundingClientRect().top;
      const steady = () => original.isConnected && button() === original &&
        Math.abs(original.getBoundingClientRect().top - before) <= 1 && document.querySelector(".pane").scrollTop === 80;
      original.click();
      await wait();
      const during = steady() && original.disabled && document.body.innerText.includes("connecting privately") && !!document.querySelector(".connection-note .connecting svg").getBoundingClientRect().width;
      update({ connection: "direct" });
      update("address-ready");
      await wait();
      return { during, after: steady() && !original.disabled, checked: original.getAttribute("aria-checked") };
    };
  `, { dark: "theme-dark tl-motion" }, { focused: true });
  expect(result.dark).toEqual({ during: true, after: true, checked: "false" });
}, 20_000);
