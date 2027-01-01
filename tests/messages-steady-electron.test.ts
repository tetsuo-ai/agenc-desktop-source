/** Nothing in Messages flashes, moves or loses its words while something short is going on. */
import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("keeps the words of the button that unlocks, and pales it only when it takes longer", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      let release;
      window.messages = {
        subscribe() {},
        async request(req) {
          if (req.action === "resume") await new Promise(done => release = done);
          return { ok: true, inbox: req.action === "resume" ? { state: "open", account: "me", online: true,
            history: "forever", current: null, contacts: [], restored: false } : { state: "locked", mode: "saved" } };
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = ms => new Promise(done => setTimeout(done, ms));
      await wait(300);
      const button = document.querySelector(".setup-submit button.accent"), look = () => getComputedStyle(button);
      const color = look().color;
      button.click();
      await wait(120);
      const box = button.getBoundingClientRect(), sign = document.querySelector(".setup-submit .status");
      const at = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const soon = { words: button.textContent, sameColor: look().color === color, paler: look().opacity !== "1", free: at === button,
        spoken: sign.textContent, sign: sign.getBoundingClientRect().width };
      await wait(1300);
      const late = { words: button.textContent, sameColor: look().color === color, paler: look().opacity !== "1" };
      release();
      return { soon, late };
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual({
    soon: { words: "Unlock Messages", sameColor: true, paler: false, free: true, spoken: "Please wait…", sign: 1 },
    late: { words: "Unlock Messages", sameColor: true, paler: true },
  });
}, 30_000);

it("marks a send that lasts with a clock and a sent line with one check, in the same place and without a word", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "Waiting for your contact's device to be ready.", checkingDevice: true, readThrough: null, lines: [] };
      const line = (mine, state) => chat.lines.push({ id: chat.lines.length + 1, mine, text: "Line " + chat.lines.length, state,
        time: new Date().toISOString() });
      for (let n = 0; n < 40; ++n) line(n % 2 === 0, n % 2 ? "received" : "sent");
      let update, reads = 0, online = true;
      window.messages = {
        subscribe(f) { update = f; },
        async request(req) {
          if (req.action === "read") { ++reads; chat.unread = 0; chat.readThrough = null; }
          return structuredClone({ ok: true, inbox: { state: "open", account: "me", online, history: "forever",
            current: chat, contacts: [chat], restored: false } });
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = ms => new Promise(done => setTimeout(done, ms));
      const change = async ms => { update("changed"); await wait(ms ?? 60); };
      const q = sel => document.querySelector(sel);
      await wait(200);
      const out = { check: { atOnce: !q(".warning[role=status]").hidden } };
      // The page asks again on its own while the check goes on.
      await wait(3100);
      out.check.after3 = !q(".warning[role=status]").hidden;
      chat.checkingDevice = false; chat.stopped = "";
      await change();
      out.check.done = !q(".warning[role=status]").hidden;
      const lines = q(".lines"), last = sel => lines.lastElementChild.querySelector(sel);
      const place = () => [".words", ".bubble", ".mark", ".stamp"].map(sel => { const b = last(sel).getBoundingClientRect();
        return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v * 10) / 10).join(); }).join(" ");
      const words = () => [...last(".stamp").children].filter(x => !x.classList.contains("visually-hidden")).map(x => x.textContent).join("").replace(/\d.*/, "");
      const said = () => last(".stamp .visually-hidden").textContent;
      const marks = () => [...last(".mark").children].filter(x => getComputedStyle(x).opacity !== "0").map(x => x.getAttribute("class")).join();
      line(true, "sending");
      await change();
      const at = place(), bubble = last(".bubble");
      const same = () => place() === at && last(".bubble") === bubble;
      out.sending = { atOnce: marks(), words: words(), said: said() };
      await wait(900);
      out.sending.late = marks();
      out.sending.still = same();
      chat.lines.at(-1).state = "sent";
      await change();
      out.sent = { marks: marks(), words: words(), said: said(), still: same() };
      // A line that waits behind another one is on its way and gets no words either.
      line(true, "queued");
      await change();
      const behind = place();
      out.behind = { atOnce: marks(), words: words(), said: said() };
      await wait(900);
      out.behind.late = marks();
      chat.lines.at(-1).state = "sent";
      await change();
      out.behind.still = place() === behind;
      // Compare three queued lines with an equally short line that never waited.
      document.documentElement.classList.add("tl-motion");
      online = false;
      for (const state of ["sent", "queued", "queued", "queued"]) {
        line(true, state);
        chat.lines.at(-1).text = "ok";
      }
      await change(400);
      const bubbles = [...lines.querySelectorAll(".bubble")].slice(-4);
      const widths = () => bubbles.map(b => b.getBoundingClientRect().width);
      const [natural, wide] = widths();
      const bottom = () => bubbles.at(-1).getBoundingClientRect().bottom;
      const end = bottom();
      const waiting = place(), clock = last(".mark svg");
      out.queued = { marks: marks(), words: words() };
      online = true;
      await change();
      const between = place() === waiting && last(".mark svg") === clock;
      for (const item of chat.lines.slice(-3)) item.state = "sent";
      await change();
      out.queued.still = between && place() === waiting;
      const seen = [];
      for (let start = performance.now(); performance.now() - start < 500;) {
        await new Promise(requestAnimationFrame);
        seen.push([widths().at(-1), bottom()]);
      }
      out.queued.settled = widths().every(width => width === natural) &&
        seen.some(([width]) => width > natural + 1 && width < wide - 1) &&
        seen.every(([, y]) => Math.abs(y - end) < 1);
      out.queued.then = words() + marks();
      document.documentElement.classList.remove("tl-motion");
      for (const state of ["unsure", "failed"]) { line(true, state); await change(); out[state] = words() + " " + marks(); }
      const mark = () => !!q(".contact .badge");
      const incoming = async () => { line(false, "received"); chat.unread++; chat.readThrough = chat.lines.at(-1).id; await change(); };
      await incoming();
      out.unread = { reading: mark() };
      await wait(1000);
      out.unread.read = reads === 1 && !mark();
      lines.scrollTop -= 300;
      await wait(60);
      await incoming();
      out.unread.above = mark();
      lines.scrollTop = lines.scrollHeight;
      await wait(60);
      out.unread.back = mark();
      return out;
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual({
    check: { atOnce: false, after3: true, done: false },
    sending: { atOnce: "", words: "", said: "Not sent yet", late: "waiting", still: true },
    sent: { marks: "sent", words: "", said: "Sent", still: true },
    behind: { atOnce: "", words: "", said: "Not sent yet", late: "waiting", still: true },
    queued: { marks: "waiting", words: "Queued on this device", still: true, settled: true, then: "sent" },
    unsure: "Unconfirmed alert",
    failed: "Failed alert",
    unread: { reading: false, read: true, above: true, back: false },
  });
}, 40_000);

it("brings a new line up together with those above it, keeps lines of one person together, and knows what day it is", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const Real = Date; let ahead = 0;
      window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + ahead); } static now() { return Real.now() + ahead; } };
      const noon = new Date(); noon.setHours(12, 0, 0, 0);
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null, lines: [] };
      const line = (mine, minutes, state = mine ? "sent" : "received") => chat.lines.push({ id: chat.lines.length + 1, mine, text: "Line " + chat.lines.length, state,
        time: new Date(+noon + minutes * 60000).toISOString() });
      for (let n = 0; n < 30; ++n) line(n % 2 === 0, n * 10 - 1440);
      line(true, 0); line(true, 4); line(true, 10); line(false, 11);
      let update, reads = 0, waits = 0;
      window.messages = { subscribe(f) { update = f; }, async request(req) {
        if (req.action === "read") { ++reads; chat.unread = 0; chat.readThrough = null; }
        return structuredClone({ ok: true, inbox: { state: "open", account: "me",
          online: true, history: "forever", current: chat, contacts: [chat], restored: false } }); } };
      // How often the wait before a line counts as read begins.
      const later = window.setTimeout.bind(window);
      window.setTimeout = (f, ms, ...rest) => { if (ms === 850) ++waits; return later(f, ms, ...rest); };
      await import("./src/renderer/src/messages/index.ts");
      const wait = ms => new Promise(done => setTimeout(done, ms));
      await wait(200);
      const lines = document.querySelector(".lines"), row = n => lines.children[n], top = n => row(n).querySelector(".bubble").getBoundingClientRect().top;
      const gap = n => Math.round(top(n) - row(n - 1).querySelector(".bubble").getBoundingClientRect().bottom);
      const days = () => [...lines.querySelectorAll("[data-day]")].map(x => x.dataset.day);
      const out = { together: gap(31), pause: gap(32), other: gap(33), days: days() };
      // Every frame of an arrival, seen at the line above the new one.
      const arrival = async mine => {
        const last = lines.children.length - 1, from = top(last), seen = [];
        line(mine, 30 + last, mine ? "sending" : "received");
        if (!mine) { chat.unread = 1; chat.readThrough = chat.lines.at(-1).id; }
        update("changed");
        for (let start = performance.now(); performance.now() - start < 450;) { await new Promise(requestAnimationFrame); seen.push(top(last)); }
        const way = from - seen.at(-1), end = lines.scrollHeight - lines.clientHeight - lines.scrollTop;
        return { up: way > 30, smooth: seen.every((y, n) => y <= (n ? seen[n - 1] : from) + .5) && seen.filter(y => y < from - 1 && y > seen.at(-1) + 1).length > 2, end: end <= 1 };
      };
      out.own = await arrival(true);
      chat.lines.at(-1).state = "sent";
      update("changed");
      await wait(500);
      out.check = [...lines.lastElementChild.querySelectorAll(".mark svg")].map(x => x.getAttribute("class"));
      out.settled = !lines.querySelector("[data-arrived]");
      out.theirs = await arrival(false);
      // It counts as read from its arrival on. Its movement does not begin the wait again: its number would show beside Messages.
      await wait(700);
      out.read = { waits, reads };
      // Whoever reads further up stays there.
      lines.scrollTop -= 300;
      await wait(60);
      const reading = lines.scrollTop;
      line(false, 90); update("changed");
      await wait(300);
      out.reading = lines.scrollTop === reading;
      // After midnight today is yesterday, also when nothing new has come.
      ahead = 86400000;
      update("changed");
      await wait(60);
      out.later = days().at(-1);
      return out;
    };
  `, { chat: "tl-motion" }, { focused: true });
  const move = { up: true, smooth: true, end: true };
  expect(result.chat).toEqual({ together: 3, pause: 14, other: 14, days: ["Yesterday", "Today"], own: move, check: ["sent"], settled: true, theirs: move, read: { waits: 1, reads: 1 }, reading: true, later: "Yesterday" });
}, 30_000);

it("counts a line as read on time while the reader writes and sends below it, and not when it is out of sight", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null, lines: [] };
      const line = (mine, state) => chat.lines.push({ id: chat.lines.length + 1, mine, text: "Line " + chat.lines.length, state, time: new Date().toISOString() });
      for (let n = 0; n < 40; ++n) line(n % 2 === 0, n % 2 ? "received" : "sent");
      const wait = ms => new Promise(done => setTimeout(done, ms));
      let update, arrived = 0, read = [], slow = 60;
      window.messages = { subscribe(f) { update = f; }, async request(req) {
        if (req.action === "read") { read.push(performance.now() - arrived); chat.unread = 0; chat.readThrough = null; }
        if (req.action === "send") {
          await wait(slow);
          // On its way the own line hides the boundary, as in the app. Then the oldest line leaves the page.
          line(true, "sending"); chat.lines.shift();
          const through = chat.readThrough, own = chat.lines.at(-1);
          chat.readThrough = null;
          setTimeout(() => { own.state = "sent"; if (chat.unread) chat.readThrough = through; update("changed"); }, 120);
        }
        return structuredClone({ ok: true, inbox: { state: "open", account: "me", online: true, history: "forever", current: chat, contacts: [chat], restored: false } });
      } };
      await import("./src/renderer/src/messages/index.ts");
      await wait(200);
      const lines = document.querySelector(".lines"), field = document.querySelector("textarea");
      const write = text => { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); };
      const press = () => field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      let id = 1000;
      const incoming = () => { chat.lines.push({ id: ++id, mine: false, text: "Theirs", state: "received", time: new Date().toISOString() }); chat.lines.shift();
        chat.unread++; chat.readThrough = id; arrived = performance.now(); read = []; update("changed"); };
      // When the line counted as read after its arrival, in the steps that matter: on time, right after the send, or never.
      const when = () => read.length !== 1 ? read.length + " times" : read[0] < 840 ? "early" : read[0] < 960 ? "on time" : read[0] < 1300 ? "after the send" : "late";
      const out = {};
      incoming();
      const tall = [];
      for (let n = 1; n < 7; ++n) { await wait(100); write("word\n".repeat(n)); tall.push(field.clientHeight); }
      await wait(1200);
      out.writing = [when(), tall.at(-1) > tall[0]];
      write("");
      await wait(100);
      for (const after of [100, 400, 600]) { incoming(); await wait(after); write("own"); press(); await wait(1500); out[after] = when(); }
      // Enter shortly before the wait is over: the own line still moves up, and the send holds the host.
      incoming(); await wait(800); write("own"); press(); await wait(1500); out[800] = when();
      incoming(); for (let n = 0; n < 3; ++n) { await wait(150); write("own " + n); press(); } await wait(1500); out.three = when();
      // Out of sight nothing counts, also after a send that ended.
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      incoming(); await wait(1200); update("changed"); await wait(1200); out.behind = when();
      delete document.hasFocus;
      lines.scrollTop -= 300; await wait(60);
      incoming(); await wait(1200); update("changed"); await wait(1200); out.above = when();
      arrived = performance.now(); lines.scrollTop = lines.scrollHeight; await wait(1200); out.back = when();
      return out;
    };
  `, { chat: "tl-motion" }, { focused: true });
  expect(result.chat).toEqual({ writing: ["on time", true], 100: "on time", 400: "on time", 600: "on time", 800: "after the send",
    three: "on time", behind: "0 times", above: "0 times", back: "on time" });
}, 60_000);

it("draws Whisper's button like a chat with an agent, and nothing around the box", async () => {
  const result = await measureInLook(String.raw`
    import { createElement } from "react";
    import { createRoot } from "react-dom/client";
    import { ComposerAction } from "./src/renderer/src/components/ComposerAction.tsx";
    window.measure = async () => {
      const wait = ms => new Promise(done => setTimeout(done, ms));
      const size = node => { const b = node.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
      const drawn = node => { const s = getComputedStyle(node), i = getComputedStyle(node.querySelector("svg")), p = getComputedStyle(node.querySelector("path"));
        return [size(node), s.backgroundColor, s.color, s.opacity, size(node.querySelector("svg")), node.querySelector("path").getAttribute("d"), p.strokeWidth, p.fill]; };
      const read = (capsule, send) => {
        const circle = capsule.querySelector(".composer-action-whisper"), canvas = circle.querySelector("canvas");
        const mine = capsule.getBoundingClientRect(), next = send.getBoundingClientRect();
        const dots = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        return { button: size(capsule), wave: size(circle), square: size(circle.querySelector(".composer-action-whisper-square")),
          gap: Math.round(next.left - mine.right), level: Math.abs((mine.top + mine.bottom) - (next.top + next.bottom)) <= 1,
          ground: getComputedStyle(capsule).backgroundColor, painted: dots.some((dot, n) => n % 4 === 3 && dot > 0),
          send: [send.disabled, drawn(send)], name: capsule.title };
      };
      document.body.innerHTML = '<div class="app"><div data-chat-composer=""><div id="row" style="display:inline-flex;gap:4px;align-items:center"></div></div></div>';
      const nothing = () => {};
      const app = createRoot(document.querySelector("#row"));
      app.render(createElement(ComposerAction, { look: true, running: false, hasContent: false, sendDisabled: false, voiceDisabled: false,
        typing: false, whisperAvailable: true, whisperPreparing: true, onSend: nothing, onStop: nothing, onToggleWhisper: nothing }));
      await wait(500);
      const agent = read(document.querySelector(".composer-mic"), document.querySelector(".composer-send"));
      app.unmount();
      document.documentElement.dataset.messagesTheme = "dark:original:look:flat:pill:aurora:balanced";
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123", changed: false,
        stopped: "", checkingDevice: false, readThrough: null, lines: [{ id: 1, mine: false, state: "received", text: "Hello", time: new Date().toISOString() }] };
      window.messages = { subscribe() {}, async request() {
        return structuredClone({ ok: true, inbox: { state: "open", account: "me", online: true, history: "forever", current: chat, contacts: [chat], restored: false } });
      }, whisper: { start: () => new Promise(nothing), transcribe: async () => null, cancel() {}, onInterrupt: () => nothing } };
      await import("./src/renderer/src/messages/index.ts");
      await wait(300);
      const footer = document.querySelector("footer"), round = footer.querySelector(".accent"), capsule = footer.querySelector(".composer-mic");
      const place = round.getBoundingClientRect().left, height = footer.offsetHeight;
      const before = getComputedStyle(capsule).display;
      document.querySelector(".whisper-mode").onclick({ isTrusted: true });
      await wait(500);
      const person = read(capsule, round);
      const seen = [...footer.parentElement.querySelectorAll("small,p")].filter(node => node.textContent && !node.classList.contains("visually-hidden") &&
        node.getClientRects().length && !node.closest(".lines")).map(node => node.textContent);
      const from = [...document.querySelectorAll(".lines small")].filter(node => !node.classList.contains("visually-hidden")).map(node => node.textContent).join();
      return { agent, person, before, still: round.getBoundingClientRect().left === place && footer.offsetHeight === height, seen, from: /From/.test(from) };
    };
  `, { chat: "theme-dark tl-motion tl-look" }, { focused: true });
  const { agent, person, ...rest } = result.chat as Record<string, unknown>;
  expect(agent).toMatchObject({ button: [82, 28], wave: [64, 24], square: [10, 10], painted: true, name: "Cancel starting Whisper" });
  expect(person).toEqual(agent);
  expect(rest).toEqual({ before: "none", still: true, seen: ["Keep on this device"], from: false });
}, 40_000);

it("takes a letter typed after a click among the lines, without a frame around them", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null,
        lines: [{ id: 1, mine: false, state: "received", text: "Hello", time: "" }] };
      window.messages = { subscribe() {}, async request() { return structuredClone({ ok: true, inbox: { state: "open", account: "me",
        online: true, history: "forever", current: chat, contacts: [chat], restored: false } }); } };
      await import("./src/renderer/src/messages/index.ts");
      const wait = ms => new Promise(done => setTimeout(done, ms));
      await wait(200);
      const lines = document.querySelector(".lines"), field = document.querySelector("textarea");
      const press = (key, extra) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...extra }));
      const click = () => { field.blur(); lines.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); lines.focus(); };
      const frame = () => getComputedStyle(lines).outlineStyle !== "none";
      const taken = key => { press(key); return document.activeElement === field; };
      click();
      const clicked = { letter: taken("h") };
      click(); clicked.space = taken(" ");
      click(); clicked.arrow = taken("ArrowUp"); clicked.frame = frame();
      press("c", { ctrlKey: true }); clicked.copy = document.activeElement === field;
      field.focus(); lines.focus({ focusVisible: true });
      const keyboard = { frame: frame(), space: taken(" "), letter: taken("h") };
      return { clicked, keyboard };
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual({
    clicked: { letter: true, space: true, arrow: false, frame: false, copy: false },
    keyboard: { frame: true, space: false, letter: true },
  });
}, 30_000);

it("leaves the conversation frame for keyboard entry after Escape from Details", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        request: true, changed: false, stopped: "", checkingDevice: false, readThrough: null, lines: [] };
      let update;
      window.messages = {
        subscribe(f) { update = f; },
        async request() { return structuredClone({ ok: true, inbox: { state: "open", account: "me", online: true,
          history: "forever", current: chat, contacts: [chat], restored: false } }); }
      };
      await import("./src/renderer/src/messages/index.ts");
      const check = async () => {
        await new Promise(done => setTimeout(done, 100));
        document.querySelector(".details-trigger").click();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
        const lines = document.querySelector(".lines");
        const frame = () => document.activeElement === lines && getComputedStyle(lines).outlineStyle;
        const returned = frame();
        document.querySelector(".details-trigger").focus();
        lines.focus({ focusVisible: true });
        return [returned, frame()];
      };
      const request = await check();
      chat.request = false;
      chat.stopped = "Paused";
      update("changed");
      return [request, await check()];
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual([["none", "solid"], ["none", "solid"]]);
}, 30_000);

it("keeps both centered forms in place when an error appears", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      let registered = false;
      window.messages = {
        subscribe() {},
        async request(req) {
          if (req.action === "start") return { ok:true, inbox:{ state:"locked", mode:"new" } };
          if (req.action === "signup" && registered) return { ok:true, inbox:{ state:"open", account:"me",
            history:"forever", current:null, online:true, contacts:[], restored:false } };
          registered = true;
          return { ok:false, error:req.action === "signup" ? "Choose another name." :
            "No account found with that name or ID, or this person accepts messages only from contacts. Check the spelling." };
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = () => new Promise(done => setTimeout(done, 350));
      await wait();
      const submit = () => document.querySelector(".setup-submit .accent").click();
      const next = () => document.querySelector(".setup-controls").nextElementSibling;
      const button = () => document.querySelector(".setup-submit").getBoundingClientRect().bottom;
      const measure = async () => {
        const input = document.querySelector(".setup-field input");
        // No empty place waits under the button for words that may never come.
        const close = !next() || next().getBoundingClientRect().top - button() < 40;
        input.value = "river";
        input.dispatchEvent(new Event("input"));
        const top = input.getBoundingClientRect().top;
        submit();
        await wait();
        const error = document.querySelector(".error");
        return close && input.isConnected && !!error.textContent &&
          Math.abs(input.getBoundingClientRect().top - top) < 1 &&
          (!next() || next().getBoundingClientRect().top >= error.getBoundingClientRect().bottom);
      };
      const signup = await measure();
      submit();
      await wait();
      return [signup, await measure()];
    };
  `, { dark: "theme-dark tl-look" }, { focused:true });
  expect(result.dark).toEqual([true,true]);
}, 20_000);

it("gives the place of the signup form to the moving mark while the account is made, and back with an error", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.documentElement.dataset.messagesTheme = "dark:original:look:flat";
      document.body.innerHTML = "<main></main>";
      let answer, update;
      window.messages = {
        subscribe(f) { update = f; },
        async request(req) {
          if (req.action === "signup") return new Promise(done => { answer = done; });
          return { ok:true, inbox:{ state:"locked", mode:"new" } };
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const wait = () => new Promise(done => setTimeout(done, 450));
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const seen = selector => document.querySelector(selector).checkVisibility({ visibilityProperty:true, opacityProperty:true });
      await wait();
      const input = document.querySelector(".setup-field input");
      input.value = "river";
      input.dispatchEvent(new Event("input"));
      const top = box(".setup-field input").top;
      update({ connection:"connecting" });
      await wait();
      const waiting = [seen(".connecting"), seen(".setup-field input"), box(".connecting svg").height,
        box(".connecting").top > box(".setup-submit").bottom, box(".setup-field input").top - top];
      document.querySelector(".setup-submit .accent").click();
      await wait();
      const middle = (box(".connecting").left + box(".connecting").right) / 2;
      const making = [seen(".connecting"), seen(".setup-field input"), box(".connecting svg").height,
        Math.abs(middle - innerWidth / 2) < 1, box(".connecting").top > 100 && box(".connecting").bottom < innerHeight - 100,
        document.querySelector(".outline").getAnimations().length];
      // The connection stands. Now only the answer is missing.
      update({ connection:"ready" });
      const words = document.querySelector(".connecting").textContent;
      answer({ ok:false, error:"Choose another name." });
      await wait();
      return { waiting, making, words, answered:[seen(".connecting"), seen(".setup-field input"),
        box(".setup-field input").top - top, document.activeElement === input] };
    };
  `, { dark: "theme-dark tl-look" }, { focused:true });
  expect(result.dark).toEqual({
    waiting: [true, true, 16, true, 0],
    making: [true, false, 52, true, true, 1],
    words: "creating your account",
    answered: [false, true, 0, true],
  });
}, 20_000);

it("keeps the light signup title and first field at their original positions with Terms above the buttons", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.documentElement.dataset.messagesTheme = "light:original:look:flat";
      const strip = document.createElement("div");
      strip.id = "window-strip";
      document.body.replaceChildren(strip, document.createElement("main"));
      window.messages = { subscribe() {}, async request() { return { ok:true, inbox:{ state:"locked", mode:"new" } }; } };
      await import("./src/renderer/src/messages/index.ts");
      await new Promise(done => requestAnimationFrame(done));
      await document.fonts.ready;
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const terms = document.querySelector('a[href="https://agenc.ag/terms"]');
      const buttons = box(".setup-submit button");
      return [innerWidth, innerHeight, box("h1").top, box(".setup-field input").top,
        terms?.textContent, terms?.getBoundingClientRect().bottom <= buttons.top, buttons.bottom < innerHeight];
    };
  `, { light: "tl-look" }, { widths: [760], height: 600 });
  expect(result["light 760"]).toEqual([760, 600, 112, 158, "Terms", true, true]);
}, 20_000);
