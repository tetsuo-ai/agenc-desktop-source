import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("keeps the filter, question, reply field, send controls and audience inside the card at either width", async () => {
  const result = await measureInLook<boolean[]>(String.raw`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import "./src/renderer/market.css";
    import { JobConversation } from "./src/renderer/src/components/market/JobConversation.tsx";
    const entries = Array.from({ length: 12 }, (_, i) => ({ author: i % 2 ? "me" : "buyer",
      message: { id: "m" + i, kind: i % 2 ? "progress" : "question", parent: null, body: "Message" + "x".repeat(150) } }));
    const root = createRoot(document.getElementById("root"));
    window.measure = () => {
      flushSync(() => root.render(null));
      flushSync(() => root.render(<div className="market-workspace">{[1, 12].map(count =>
        <div key={count}><JobConversation entries={entries.slice(0, count)} me="me" deadline={1} waiting={null}
          isPrivate onSend={async () => {}} onEarlier={async () => {}} /></div>)}</div>));
      return [...document.querySelectorAll("section")].flatMap(card => {
        const press = name => flushSync(() => [...card.querySelectorAll("button")].find(b => b.textContent === name).click());
        const fits = () => {
          const bounds = card.getBoundingClientRect();
          return bounds.right <= innerWidth && card.scrollWidth <= card.clientWidth &&
            [...card.querySelectorAll("button, textarea, [id]")].every(node => {
              const r = node.getBoundingClientRect();
              return r.left >= bounds.left && r.right <= bounds.right && r.bottom <= bounds.bottom && r.height > 0;
            });
        };
        const before = fits();
        press("Reply");
        press("Mine");
        const descriptions = card.querySelector("textarea").getAttribute("aria-describedby").split(" ");
        return [before, fits(), descriptions.length === 2 && descriptions.every(id => card.contains(document.getElementById(id)))];
      });
    };
  `, undefined, { widths: [900, 360] });
  for (const checks of Object.values(result)) expect(checks).toEqual(Array(6).fill(true));
}, 60_000);
