import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("keeps the composer steady and follows new lines only at the end or after sending", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const main = document.querySelector("main");
      const chat = { chat: 1, account: "peer", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null, lines: [] };
      function append(mine) {
        const id = chat.lines.length + 1;
        chat.lines.push({ id, mine, text: "Line " + id, time: "", state: mine ? "sent" : "received" });
      }
      for (let n = 0; n < 40; ++n) append(n % 2 === 0);
      let update, release, reads = 0;
      window.messages = {
        subscribe(f) { update = f; },
        async request(req) {
          if (req.action === "send") {
            await new Promise(done => release = done);
            if (req.text === "fail") return { ok: false, unsent: true, error: "Try again." };
            append(true);
          }
          if (req.action === "read" && req.through === chat.readThrough) {
            ++reads;
            chat.unread = 0;
            chat.readThrough = null;
          }
          return structuredClone({ ok: true, inbox: { state: "open", account: "me", online: true,
            history: "forever", current: chat, contacts: [chat], restored: false } });
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const wait = ms => new Promise(done => setTimeout(done, ms));
      await frame();
      const lines = main.querySelector(".lines");
      const input = main.querySelector("textarea");
      const y = () => input.getBoundingClientRect().top;
      const visible = () => lines.lastElementChild.getBoundingClientRect().bottom <= lines.getBoundingClientRect().bottom + 1;
      const send = async text => {
        input.focus();
        input.value = text;
        input.dispatchEvent(new Event("input"));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        await frame();
      };
      const incoming = async () => {
        append(false);
        chat.unread++;
        chat.readThrough = chat.lines.at(-1).id;
        update("changed");
        await frame();
      };
      const start = y();
      const checks = { initial: visible() && lines.scrollTop > 300 };
      checks.singleScroll = document.scrollingElement.scrollHeight === document.scrollingElement.clientHeight;
      const original = lines.firstElementChild;
      checks.quiet = !lines.querySelector("[data-arrived]");
      const room = lines.clientHeight, end = lines.scrollTop;
      const still = () => y() === start && lines.clientHeight === room && lines.scrollTop === end && visible();
      update({connection:"connecting"});
      await frame();
      const notice = main.querySelector(".connection-note");
      checks.connecting = still() && notice.hidden && !notice.getAnimations().length;
      update({connection:"blocked"});
      await frame();
      const retry = notice.querySelector("button");
      const hit = retry.getBoundingClientRect();
      checks.blocked = y() === start && hit.width > 0 &&
        document.elementFromPoint(hit.left + hit.width/2, hit.top + hit.height/2) === retry;
      update({connection:"ready"});
      await frame();
      const quiet = () => still() && !main.querySelector(".status").textContent &&
        getComputedStyle(main.querySelector("footer .retention")).opacity === "1";
      await send("hello");
      // The box says nothing about a send, however long it takes, and nothing moves. The line itself has a mark for it.
      checks.busy = quiet();
      await wait(1400);
      checks.slow = quiet();
      release();
      await frame();
      checks.sent = visible() && !!lines.querySelector(".mine") && y() === start;
      await incoming();
      checks.incoming = visible() && lines.firstElementChild === original &&
        lines.lastElementChild.hasAttribute("data-arrived");
      main.style.height = "530px";
      await frame();
      checks.resized = visible();
      lines.scrollTop -= 300;
      await frame();
      const top = lines.scrollTop;
      await incoming();
      await wait(950);
      checks.reading = top === lines.scrollTop && !visible() && !reads && !!main.querySelector(".badge");
      lines.scrollTop = lines.scrollHeight;
      await frame();
      await incoming();
      for (let n = 0; !reads && n < 40; ++n) await wait(50);
      checks.resumed = visible() && reads === 1 && !main.querySelector(".badge");
      lines.scrollTop -= 300;
      await frame();
      await send("again");
      release();
      await frame();
      checks.own = visible();
      // Who has scrolled up gets the arrow of a chat with an agent. It brings them back, and the field keeps the cursor.
      const jump = main.querySelector(".jump"), hidden = () => jump.parentElement.hidden;
      const settled = hidden();
      lines.scrollTop -= 300;
      await wait(250);
      const round = jump.getBoundingClientRect(), composer = main.querySelector("footer").getBoundingClientRect();
      checks.arrow = settled && !hidden() && round.width === 32 && round.height === 32 &&
        jump.contains(document.elementFromPoint(round.left + 16, round.top + 16)) &&
        jump.querySelector("path").getBoundingClientRect().height > 7 && getComputedStyle(jump.querySelector("path")).stroke !== "none" &&
        Math.abs(round.left + 16 - (composer.left + composer.width / 2)) <= 1 && Math.abs(composer.top - round.bottom - 16) <= 1;
      jump.click();
      for (let n = 0; !(visible() && hidden()) && n < 40; ++n) await wait(50);
      checks.jumped = visible() && hidden();
      // The lines are exactly as wide as the message field, although this chat scrolls.
      const row = lines.querySelector("article").getBoundingClientRect();
      checks.aligned = Math.abs(row.left - composer.left) <= 1 && Math.abs(row.right - composer.right) <= 1 ||
        [row.left, composer.left, row.right, composer.right, lines.offsetWidth, lines.clientWidth, getComputedStyle(lines).padding].join(" ");
      const before = y();
      await send("fail");
      release();
      await frame();
      checks.error = visible() && y() === before && !!main.querySelector(".error").textContent;
      return checks;
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual({ initial: true, singleScroll: true, quiet: true, connecting: true, blocked: true,
    busy: true, slow: true, sent: true, incoming: true, resized: true,
    reading: true, resumed: true, own: true, arrow: true, jumped: true, aligned: true, error: true });
}, 30_000);

it("loads older messages above without moving the place where the person reads", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const main = document.querySelector("main");
      // A new day every 17 lines, so the day above the first line moves too.
      const line = id => ({ id, mine: id % 3 === 0, text: "Line " + id, state: id % 3 ? "received" : "sent",
        time: new Date(2026, 10, 1 + Math.floor(id / 17), 9, id % 60).toISOString() });
      const part = (from, to) => Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => line(from + i));
      let from = 91, last = 130, full = false, update;
      const chat = { chat: 1, account: "peer", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null };
      window.messages = {
        subscribe(f) { update = f; },
        async request(req) {
          if (req.action === "older") from = Math.max(1, from - 40);
          const older = part(from, last - 40), earlier = full ? false : from > 1 || undefined;
          const current = { ...chat, lines: part(last - 39, last), ...(older.length && { older }),
            ...(earlier !== undefined && { earlier }) };
          return structuredClone({ ok: true, inbox: { state: "open", account: "me", online: true,
            history: "forever", current, contacts: [current], restored: false } });
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await frame();
      const lines = main.querySelector(".lines"), input = main.querySelector("textarea");
      const at = id => [...lines.querySelectorAll(".words")].find(x => x.textContent === "Line " + id).getBoundingClientRect().top;
      const order = () => [...lines.querySelectorAll(".words")].map(x => Number(x.textContent.slice(5)));
      const button = () => lines.querySelector("button.older");
      const right = () => order().join() === part(from, last).map(x => x.id).join();
      // How far the line moved under the eyes, in pixels.
      const press = async (id, how) => {
        lines.scrollTop = 0;
        await frame();
        const before = at(id);
        button().focus();
        button().click();
        await frame();
        return Math.abs(at(id) - before) <= 1 && right();
      };
      input.value = "my draft";
      input.dispatchEvent(new Event("input"));
      const result = { quiet: lines.scrollTop > 300 && !!button() && button().getBoundingClientRect().bottom < 0 };
      result.first = await press(91) && !!button();
      result.keyboard = document.activeElement === lines;
      result.second = await press(51) && !!button();
      result.last = await press(11) && !lines.querySelector(".older");
      result.draft = main.querySelector("textarea") === input && input.value === "my draft";
      lines.scrollTop = 1200;
      await frame();
      const near = order().find(id => at(id) > lines.getBoundingClientRect().top), was = at(near), top = lines.scrollTop;
      last += 2;
      update("changed");
      await frame();
      result.arrived = lines.scrollTop === top && at(near) === was && right() && !lines.querySelector("[data-arrived]");
      // The window is full: the note stands there, and the oldest line goes when one arrives.
      full = true;
      update("changed");
      await frame();
      result.note = lines.querySelector("p.older").textContent.includes("400") && Math.abs(at(near) - was) <= 1;
      from += 3;
      last += 3;
      update("changed");
      await frame();
      result.slides = Math.abs(at(near) - was) <= 1 && right();
      // At the end it follows new lines as before.
      lines.scrollTop = lines.scrollHeight;
      await frame();
      from++;
      last++;
      update("changed");
      await frame();
      result.follows = lines.lastElementChild.getBoundingClientRect().bottom <= lines.getBoundingClientRect().bottom + 1 &&
        lines.querySelectorAll("[data-arrived]").length === 1 && lines.lastElementChild.hasAttribute("data-arrived");
      return result;
    };
  `, { chat: "" }, { focused: true });
  expect(result.chat).toEqual({ quiet: true, first: true, keyboard: true, second: true, last: true, draft: true,
    arrived: true, note: true, slides: true, follows: true });
}, 30_000);

it("matches setup geometry on New conversation, keeps the rail on the right and centers private search", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const chat = {chat:1,account:"a_peer",name:"Test contact",unread:0,waiting:0,verified:true,
        safety:"123",changed:false,stopped:"",checkingDevice:false,readThrough:null,
        lines:[{id:1,state:"received",mine:false,text:"Private history",time:""}]};
      window.messages = {
        subscribe() {},
        async request() {
          return structuredClone({ok:true,inbox:{state:"open",account:"me",online:true,
            history:"forever",current:chat,contacts:[chat],restored:false}});
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const pause = async () => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        // The writing cursor pulses without an end.
        await Promise.all(document.getAnimations().filter(anim => anim.effect.getTiming().iterations !== Infinity).map(anim => anim.finished.catch(() => {})));
      };
      const q = sel => document.querySelector(sel);
      const click = sel => q(sel).click();
      const bounds = sel => q(sel).getBoundingClientRect();
      await pause();
      const action = q("footer .accent");
      const textbox = q("textarea");
      const xy = () => [bounds("footer .accent").x,bounds("footer .accent").y,bounds("footer .accent").width].join();
      const initial = xy();
      const mode = value => {
        textbox.value = value;
        textbox.dispatchEvent(new Event("input"));
        return q("footer .accent") === action &&
          [...document.querySelectorAll("footer button")].filter(b => b.getClientRects().length).length === 1 &&
          xy() === initial && action.getAttribute("aria-label") === "Send" && action.disabled === !value.trim();
      };
      const oneButton = mode("") && mode("hello") && mode(" ") && mode("");
      const rail = bounds("aside").x >= bounds(".pane").right - 1;
      click(".more");
      const menu = !!q("dialog.row-menu[open]");
      [...document.querySelectorAll(".row-menu button")].find(b => b.textContent === "Pin until locked").click();
      await pause();
      const pinned = !q(".pin") && q(".contacts h3").textContent === "Pinned" &&
        bounds("aside header").bottom <= bounds(".contacts h3").top;
      const header = bounds(".chat-title").bottom <= bounds(".pane").top &&
        bounds(".chat-title").right >= bounds("aside").right && !q(".pane header") &&
        !q(".title-pin") && !q(".chat-title").textContent.includes("Pin") &&
        !q(".chat-title").textContent.includes("Unpin") && q(".chat-title strong").textContent === "Test contact";
      click(".more");
      [...document.querySelectorAll(".row-menu button")].find(b => b.textContent === "Unpin conversation").click();
      const unpinned = !q(".contacts h3");
      click(".more");
      [...document.querySelectorAll(".row-menu button")].find(b => b.textContent === "Pin until locked").click();
      const left = document.createElement("div");
      left.className = "app-sidebar";
      left.innerHTML = '<div class="session-item"><button class="session-item-main"><span class="label">Earlier</span></button></div><h2 class="sidebar-section-label">Pinned</h2><button class="side-primary-item">Messages</button>';
      document.body.append(left);
      const size = selector => getComputedStyle(q(selector)).fontSize;
      const consistent = size(".contact .display-name") === size(".side-primary-item") &&
        size(".chat-title strong") === size(".side-primary-item") &&
        bounds("aside .tool svg").width === 16 && bounds("aside .tool").width === 30 &&
        getComputedStyle(q("aside .tool svg")).strokeWidth === "1.5px" &&
        bounds(".contact").height === 36 && bounds(".contact .avatar").width === 18 &&
        !q(".contact small") && !q("aside").textContent.includes("Private history") && getComputedStyle(q(".contact .display-name")).whiteSpace === "nowrap" &&
        size(".contacts h3") === size(".sidebar-section-label") && size("aside h1") === size(".side-primary-item");
      left.remove();
      const checkSearch = async trigger => {
        click(trigger);
        await pause();
        const box = bounds("dialog.contact-search");
        const pane = bounds(".pane");
        const centered = Math.abs(box.left + box.right - pane.left - pane.right) < 2 &&
          Math.abs(box.top + box.bottom - pane.top - pane.bottom) < 2 &&
          box.left > pane.left && box.right < pane.right &&
          document.activeElement === q(".search-field input");
        q("dialog.contact-search").close();
        await pause();
        return centered;
      };
      const centered = await checkSearch("aside [aria-label='Search conversations']");
      const toggle = q(".toggle-list");
      const anchor = bounds(".toggle-list").x;
      const start = bounds(".pane").width;
      const input = q("textarea");
      input.value = "draft";
      toggle.focus();
      toggle.click();
      const moving = document.getAnimations().find(a => a.transitionProperty === "grid-template-columns");
      const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
      let smooth = reduce ? !moving : !!moving;
      if (moving) {
        moving.pause();
        moving.currentTime = 45;
        smooth &&= bounds(".pane").width > start && bounds(".pane").width < innerWidth &&
          bounds(".toggle-list").x === anchor && q("aside").inert;
        moving.play();
      }
      await pause();
      const hidden = !q("aside").checkVisibility({visibilityProperty:true}) && toggle.checkVisibility() &&
        toggle.getAttribute("aria-expanded") === "false" && bounds(".pane").width === innerWidth;
      const fullWidth = !q(".chat-title [aria-label='Unread conversations']") && !!q(".chat-title [aria-label='Mute notifications']");
      toggle.click();
      await pause();
      toggle.click();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      toggle.click();
      await pause();
      smooth &&= bounds(".pane").width === start && bounds(".toggle-list").x === anchor &&
        !q("aside").inert && document.activeElement === toggle && toggle.getAttribute("aria-expanded") === "true" &&
        q("textarea") === input && input.value === "draft";
      click("[aria-label='New conversation']");
      await pause();
      const setup = bounds(".setup-screen");
      const compact = Math.abs(2*setup.left + setup.width - innerWidth)<2 &&
        setup.width === 380 && getComputedStyle(q(".setup-intro h1")).fontSize === "18px" &&
        getComputedStyle(q(".setup-field input")).fontSize === "12.5px" &&
        !q(".account-settings").checkVisibility() && !q("aside").checkVisibility();
      click(".setup-secondary");
      const account = q(".account-settings").checkVisibility();
      click(".exit-new");
      return {oneButton,rail,pinned,menu,header,unpinned,consistent,centered,fullWidth,hidden,smooth,compact,account,back:!!q("textarea")};
    };
  `, { chat: "tl-motion" }, {focused:true});
  expect(result.chat).toEqual({oneButton:true,rail:true,pinned:true,menu:true,header:true,unpinned:true,consistent:true,centered:true,fullWidth:true,hidden:true,smooth:true,compact:true,account:true,back:true});
},30_000);

it("follows all Desktop palettes live, retaining the draft and clearing old colors on reset", async () => {
  const result = await measureInLook(String.raw`
    import { INTERFACE_COLORS } from "./src/renderer/src/interfaceColors.ts";
    import { followMessagesTheme } from "./src/renderer/src/messages/theme.ts";
    import "./src/renderer/src/messages/messages.css";
    window.measure = async () => {
      const root = document.documentElement;
      document.body.innerHTML = '<main class="open"><aside></aside><div class="pane"><article data-day="Today"><div class="bubble">Hi<small>9:41</small></div></article>' +
        '<article class="mine"><div class="bubble">Hello<small>9:41</small></div></article><article class="notice"><div class="bubble">Note<small>9:41</small></div></article><footer><textarea>Draft</textarea></footer></div></main>';
      const draft = document.querySelector("textarea");
      draft.focus();
      followMessagesTheme(root);
      const issues = [];
      const rgb = hex => "rgb(" + hex.slice(1).match(/../g).map(v => parseInt(v,16)).join(", ") + ")";
      const pixel = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      // What is on the screen: each colour laid over those behind it.
      const drawn = (...colors) => { for (const color of colors) { pixel.fillStyle = color; pixel.fillRect(0,0,1,1); } return [...pixel.getImageData(0,0,1,1).data].slice(0,3); };
      const light = color => { const [r,g,b] = color.map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
      const contrast = (a, b) => { const [low, high] = [light(a), light(b)].sort((x, y) => x - y); return (high + .05) / (low + .05); };
      // The words, the small time and the day can be read on every bubble, and an own line has a colour of its own.
      const readable = key => {
        const page = getComputedStyle(document.querySelector(".pane")).backgroundColor, bubbles = [...document.querySelectorAll(".bubble")];
        for (const bubble of bubbles) {
          const ground = getComputedStyle(bubble).backgroundColor;
          for (const node of [bubble, bubble.querySelector("small")]) {
            const seen = contrast(drawn(page, ground, getComputedStyle(node).color), drawn(page, ground));
            if (seen < 4.5) issues.push({ key, line: bubble.parentElement.className, node: node.tagName, seen });
          }
        }
        const pill = getComputedStyle(document.querySelector("[data-day]"), "::before");
        if (contrast(drawn(page, pill.backgroundColor, pill.color), drawn(page, pill.backgroundColor)) < 4.5) issues.push({ key, line: "day" });
        if (new Set(bubbles.map(bubble => drawn(page, getComputedStyle(bubble).backgroundColor).join()).concat(drawn(page).join())).size !== 4) issues.push({ key, line: "colors" });
      };
      for (const mode of ["dark","light"]) for (const layout of ["look","classic"]) {
        for (const p of [...INTERFACE_COLORS, INTERFACE_COLORS[0]]) {
          const key = [mode, p.id, layout, "flat"].join(":");
          root.dataset.messagesTheme = key;
          await Promise.resolve();
          const c = p[mode];
          const originalLook = p.id === "original" && layout === "look";
          const expected = originalLook
            ? (mode === "dark" ? ["#171717","#212121","#303030","#ececec"] : ["#f9f9f9","#ffffff","#f2f2f2","#0d0d0d"])
            : [c.sidebar,c.chat,c.raised,c.text];
          const observed = ["aside",".pane","article:not(.mine) .bubble"].map(sel => getComputedStyle(document.querySelector(sel)).backgroundColor);
          observed.push(getComputedStyle(draft).color);
          if (root.dataset.interfaceColors !== p.id || observed.some((v,i) => v !== rgb(expected[i])) ||
            document.activeElement !== draft || draft.value !== "Draft") issues.push({key,observed});
          readable(key);
          root.dataset.messagesTheme = key.replace("flat", "glass");
          await Promise.resolve();
          readable(root.dataset.messagesTheme);
        }
      }
      return issues;
    };
  `, { chat: "tl-motion" }, { focused:true });
  expect(result.chat).toEqual([]);
},30_000);

it("puts the first keystroke into the composer after finding, answering and selecting a contact", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.body.innerHTML = "<main></main>";
      const first = { chat:1, account:"first", name:"River", unread:0, waiting:0, verified:false,
        safety:"123", changed:false, stopped:"", checkingDevice:false, readThrough:null, lines:[] };
      const second = { ...first, chat:2, account:"second", name:"Sky", request:true,
        lines:[{id:1,state:"received",mine:false,text:"Hello",time:""}] };
      let current = null, before, steady;
      window.messages = {
        subscribe() {},
        async request(req) {
          if (req.action === "open" && req.account === "River") current = first;
          if (req.action === "show") current = req.chat === 2 ? second : first;
          if (req.action === "answer" && req.chat === 2) {
            steady = before === q(".request-answers button:last-child").getBoundingClientRect().top;
            second.request = false;
          }
          return structuredClone({ok:true,inbox:{state:"open",account:"me",online:true,
            history:"forever",current,contacts:current ? [first,second] : [],restored:false}});
        }
      };
      await import("./src/renderer/src/messages/index.ts");
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const q = sel => document.querySelector(sel);
      const click = async control => { control.focus(); control.click(); await frame(); };
      const type = () => {
        const input = q("textarea");
        return !!input && document.activeElement === input && !input.disabled &&
          document.execCommand("insertText",false,"x") && input.value === "x";
      };
      await frame();
      const peer = q('input[name="Name or account ID"]');
      peer.value = "River";
      peer.dispatchEvent(new Event("input"));
      await click(peer.form.querySelector('button[type="submit"]'));
      const found = type();
      await click(q('[data-account="second"]'));
      const gated = !q("textarea");
      before = q(".request-answers button:last-child").getBoundingClientRect().top;
      await click(q(".request-answers button:last-child"));
      const answered = type();
      await click(q('[data-account="first"]'));
      return {found,gated,steady,answered,selected:type()};
    };
  `, { chat: "tl-motion" }, { focused:true });
  expect(result.chat).toEqual({found:true,gated:true,steady:true,answered:true,selected:true});
},30_000);

it("marks the place to write like a chat with an agent, grows with the draft, and marks unread chats and requests with a line and their number", async () => {
  const result = await measureInLook(String.raw`
    window.measure = async () => {
      document.documentElement.dataset.messagesTheme = "dark:original:look:flat:pill";
      document.body.innerHTML = "<main></main>";
      const chat = { chat: 1, account: "peer", name: "lena", unread: 0, waiting: 0, verified: true, safety: "123",
        changed: false, stopped: "", checkingDevice: false, readThrough: null, lines: [] };
      const inbox = { state: "open", account: "me", online: true, history: "forever", current: chat,
        contacts: [chat, { ...chat, chat: 2, account: "other", name: "mia", unread: 3 },
          { ...chat, chat: 3, account: "new", name: "noah", unread: 2, request: true }], restored: false };
      let update;
      window.messages = { subscribe(fn) { update = fn; }, async request(r) {
        if (r.action === "mute") { chat.muted = r.muted; return true; }
        return structuredClone({ ok: true, inbox });
      } };
      await import("./src/renderer/src/messages/index.ts");
      const frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      await frame();
      const field = document.querySelector("textarea");
      const layer = document.querySelector(".composer-caret-layer");
      const shape = layer.querySelector(".composer-caret-shape");
      const text = document.querySelector(".message-text");
      field.focus();
      await frame();
      const place = shape.getBoundingClientRect(), box = field.getBoundingClientRect();
      const empty = { shown: layer.dataset.visible, inField: place.left >= box.left && place.bottom <= box.bottom,
        width: Math.round(place.width), height: Math.round(place.height), native: getComputedStyle(field).caretColor,
        placeholder: field.placeholder, choice: document.documentElement.dataset.caretStyle };
      field.value = "First line\nSecond line";
      field.setSelectionRange(22, 22);
      field.dispatchEvent(new Event("input"));
      await frame();
      const range = document.createRange();
      range.selectNodeContents(text.firstElementChild);
      const last = [...range.getClientRects()].at(-1), now = shape.getBoundingClientRect();
      const written = { atTheEnd: Math.abs(now.left - last.right) < 2 && now.top < last.bottom && now.bottom > last.top,
        grew: field.offsetHeight > box.height, layers: text.offsetHeight === field.offsetHeight && text.clientWidth === field.clientWidth,
        once: getComputedStyle(field).color === "rgba(0, 0, 0, 0)" && getComputedStyle(text).color !== "rgba(0, 0, 0, 0)" };
      const unread = [...document.querySelectorAll(".contact .badge")].map(badge => {
        const line = badge.closest(".contact-line"), row = line.getBoundingClientRect(), edge = getComputedStyle(line, "::before");
        const place = badge.getBoundingClientRect(), more = line.querySelector(".more").getBoundingClientRect();
        return { number: badge.textContent, color: getComputedStyle(badge).backgroundColor, edge: edge.backgroundColor, width: edge.width, left: edge.left,
          right: Math.round(row.right - place.right), inside: place.left >= more.left - 4 && place.right <= more.right,
          middle: Math.abs(place.top + place.height / 2 - row.top - row.height / 2) < 1 };
      });
      const root = document.documentElement;
      root.setAttribute("data-palette", "light");
      const light = getComputedStyle(document.querySelector("[data-unread=request] .badge"));
      const inLight = [light.backgroundColor, light.color];
      root.setAttribute("data-palette", "dark");
      const badge = document.querySelector(".contact .badge"), options = badge.closest(".contact-line").querySelector(".more");
      // With the keyboard on the row its options show. The number stands beside them then.
      badge.closest(".contact").focus();
      await new Promise(done => setTimeout(done, 300));
      const beside = badge.getBoundingClientRect().right <= options.getBoundingClientRect().left && getComputedStyle(options).opacity === "1";
      field.focus();
      const toggle = document.querySelector(".toggle-list");
      const x = toggle.getBoundingClientRect().x;
      const stripe = () => getComputedStyle(toggle,"::before");
      const hidden = stripe().content === "none";
      toggle.click();
      await frame();
      const yellow = stripe().backgroundColor === getComputedStyle(badge).backgroundColor && stripe().width === "3px";
      const bell = document.querySelector('[aria-label="Mute notifications"]');
      const path = bell.querySelector("path").getAttribute("d");
      bell.click();
      await frame();
      const muted = document.querySelector('[aria-label="Turn notifications on"]');
      const crossed = muted.querySelector("path").getAttribute("d") !== path && chat.muted;
      muted.click();
      await frame();
      inbox.contacts[1].unread = 0;
      update("changed");
      await frame();
      const orange = stripe().backgroundColor;
      inbox.contacts[2].unread = 0;
      update("changed");
      await frame();
      const steady = toggle.getBoundingClientRect().x === x && stripe().content === "none" && field.isConnected &&
        field.value === "First line\nSecond line" && !chat.muted;
      return { hidden, yellow, orange, inLight, beside, crossed, steady, empty, written, unread };
    };
  `, { chat: "tl-motion" }, { focused: true });
  expect(result.chat).toEqual({
    hidden:true, yellow:true, orange:"rgb(255, 123, 46)", inLight:["rgb(224, 101, 0)", "rgb(0, 0, 0)"], beside:true, crossed:true, steady:true,
    empty: { shown: "true", inField: true, width: 3, height: 18, native: "rgba(0, 0, 0, 0)", placeholder: "", choice: "pill" },
    written: { atTheEnd: true, grew: true, layers: true, once: true },
    unread: [["3", "rgb(226, 197, 91)"], ["2", "rgb(255, 123, 46)"]].map(([number, color]) =>
      ({ number, color, edge: color, width: "3px", left: "0px", right: 14, inside: true, middle: true })),
  });
}, 30_000);
