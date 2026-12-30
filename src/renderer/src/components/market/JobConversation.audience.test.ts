import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { JobConversation, type JobConversationProps } from "./JobConversation.js";

afterEach(() => { vi.unstubAllGlobals(); });
const audience = "Private to this job’s buyer and worker.";
const ENTRIES: JobConversationProps["entries"] = [
  { author: "FictionalBuyer", message: { id: "q1", kind: "question", parent: null, body: "Can the fictional report include a chart?" } },
];

function props(overrides: Partial<JobConversationProps> = {}): JobConversationProps {
  return { entries: ENTRIES, me: "FictionalWorker", deadline: Date.UTC(2027, 0, 1), waiting: null, onSend: async () => {}, ...overrides };
}

describe("audience label beside the send control", () => {
  it("labels an explicitly private conversation by the composer, without promising encryption", () => {
    const html = renderToStaticMarkup(createElement(JobConversation, props({ isPrivate: true })));
    expect(html).toContain(audience);
    expect(audience.toLowerCase()).not.toMatch(/encrypt|end-to-end/);
    const id = /<small[^>]*id="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeTruthy();
    expect(html.split(`aria-describedby="${id}"`)).toHaveLength(4);
    expect(html).toContain(">Ask a question<");
    expect(html).toContain(">Share progress<");
    // The label sits by the send controls, after them in the composer.
    expect(html.indexOf(">Share progress<")).toBeLessThan(html.indexOf(audience));
  });

  it("keeps ordinary job messages neutral, including when privacy is not stated", () => {
    for (const extra of [{}, { isPrivate: false }]) {
      const html = renderToStaticMarkup(createElement(JobConversation, props(extra)));
      expect(html).not.toContain(audience);
      expect(html).not.toMatch(/private/i);
      expect(html).not.toContain("aria-describedby");
      expect(html).toContain(">Ask a question<");
    }
  });

  it("adds and removes the label when switching between private and ordinary conversations, and sends the original text unchanged", async () => {
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const onSend = vi.fn(async () => {});
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    const render = (isPrivate: boolean) => root.render(createElement(JobConversation, props({ isPrivate, onSend })));
    await act(async () => { render(false); });
    expect(document.body.textContent).not.toContain(audience);
    await act(async () => { render(true); });
    expect(document.body.textContent).toContain(audience);
    const area = document.querySelector("textarea")!;
    const typed = "  Here is the fictional chart, as asked.  ";
    await act(async () => { area.value = typed; area.dispatchEvent(new MiniEvent("input")); area.dispatchEvent(new MiniEvent("change")); });
    await act(async () => { render(false); });
    expect(document.body.textContent).not.toContain(audience);
    expect(document.querySelector("textarea")!.value).toBe(typed);
    await act(async () => { render(true); });
    expect(document.body.textContent).toContain(audience);
    expect(document.querySelector("textarea")!.value).toBe(typed);
    await act(async () => { buttonNamed(dom, "Ask a question")!.dispatchEvent(new MiniEvent("click")); });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("question", typed, null);
    await act(async () => { root.unmount(); });
  });

  it("shows the label beside Send reply in a private conversation and sends the reply text unchanged", async () => {
    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const { document } = dom;
    const onSend = vi.fn(async () => {});
    const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
    await act(async () => { root.render(createElement(JobConversation, props({ isPrivate: true, onSend }))); });
    await act(async () => { buttonNamed(dom, "Reply")!.dispatchEvent(new MiniEvent("click")); });
    const send = buttonNamed(dom, "Send reply")!;
    expect(send).toBeDefined();
    await act(async () => { buttonNamed(dom, "Mine")!.dispatchEvent(new MiniEvent("click")); });
    expect(document.querySelectorAll("li")).toHaveLength(0);
    const id = document.querySelectorAll("small").find(s => s.textContent === audience)?.getAttribute("id");
    expect(id).toBeTruthy();
    expect(send.getAttribute("aria-describedby")).toBe(id);
    const preview = document.querySelectorAll("p").find(p => p.textContent.includes("Replying to: Can the fictional report"));
    expect(preview).toBeDefined();
    expect(document.querySelector("textarea")!.getAttribute("aria-describedby")?.split(" ")).toEqual([preview!.getAttribute("id"), id]);
    expect(document.body.textContent).toContain(audience);
    const area = document.querySelector("textarea")!;
    await act(async () => { area.value = "Fictional reply text"; area.dispatchEvent(new MiniEvent("input")); area.dispatchEvent(new MiniEvent("change")); });
    await act(async () => { send.dispatchEvent(new MiniEvent("click")); });
    expect(onSend).toHaveBeenCalledWith("reply", "Fictional reply text", "q1");
    await act(async () => { root.unmount(); });
  });
});
