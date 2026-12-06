import { expect, it } from "vitest";
import { measureInLook } from "./helpers/look-page.js";

it("binds the required names to the posted request and blocks invalid names", async () => {
  const { dark } = await measureInLook<{
    quoted: unknown;
    confirmed: boolean;
    problems: string[];
    skipped: boolean;
  }>(String.raw`
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { flushSync } from "react-dom";
    import { PostRequestForm } from "./src/renderer/src/components/market/MarketHire";
    import { createMockMarket } from "./src/renderer/src/devMockMarket";
    import { outputAgreementFromSpec } from "./src/vendor/agenc-wallet/job-exchange";
    window.measure = async () => {
      const wallet = createMockMarket();
      const quotes = [];
      window.agenc.marketCall = async (method, params) => {
        if (method === "wallet.quotePost") quotes.push(params);
        return wallet.marketCall(method, params);
      };
      let posted;
      const root = createRoot(document.getElementById("root"));
      flushSync(() => root.render(<PostRequestForm initial="Write the welcome report." refresh={()=>{}} onCancel={()=>{}}
        onPosted={job => { posted = job; }} confirm={async approvalId => {
          const decided = await wallet.marketCall("approvals.decide", { approvalId, approve: true });
          if (!decided.ok) throw Error(decided.error.message);
          return decided.result.job;
        }}/>));
      function enter(field, value) {
        const control = document.querySelector(field);
        if (!control) throw Error("Missing field " + field);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value").set.call(control, value);
        flushSync(() => control.dispatchEvent(new Event("input", { bubbles: true })));
      }
      async function waitFor(test) {
        for (let i=0; i<100 && !test(); i++) await new Promise(resolve => setTimeout(resolve, 20));
        if (!test()) throw Error(document.body.innerText);
      }
      const field = '[aria-label="Required files"]';
      const post = () => document.querySelector(".market-post button.market-button-primary");
      enter('.market-dollar input', "1");
      await waitFor(() => !post().disabled);
      const before = quotes.length;
      const problems = [];
      for (const names of ["../welcome.txt", "welcome.txt\nWELCOME.txt", "image.exe", Array.from({length: 9}, (_, i) => "file" + i + ".txt").join("\n")]) {
        enter(field, names);
        if (!post().disabled) throw Error("The form can post with invalid names");
        const problem = document.querySelector('[role="alert"]');
        problems.push(problem?.textContent ?? "");
      }
      await new Promise(resolve => setTimeout(resolve, 300));
      const skipped = quotes.length === before;
      enter(field, "welcome.txt\nreport.csv");
      await waitFor(() => !post().disabled);
      post().click();
      await waitFor(() => posted);
      root.unmount();
      return {quoted: quotes.at(-1).outputs, confirmed: JSON.stringify(outputAgreementFromSpec(posted)) === JSON.stringify(quotes.at(-1).outputs), problems, skipped};
    };
  `, { dark: "platform-mac theme-dark tl-look" });
  expect(dark!.quoted).toEqual({ requiredFiles: ["welcome.txt", "report.csv"], allowTextOnly: false });
  expect(dark!.confirmed).toBe(true);
  expect(dark!.skipped).toBe(true);
  expect(dark!.problems.every(Boolean)).toBe(true);
}, 40_000);
