import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { PublicRequestPrivacyPreview } from "./MarketHire.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("marks likely contacts and home paths only while open, keeping the public text intact through edits", async () => {
  const brief = "Read /Users/alex.rivera/Documents/q4.md and email alex.rivera@example.test.\n<em>Keep this</em>";
  const checks = ["Check /home/samira/work/checklist.txt and ~/exports/summary.csv", "Include headings", "Ask jordan+qa@fictional.invalid"];
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  const render = (text: string, lines: string[]) => act(async () => root.render(createElement(PublicRequestPrivacyPreview, {
    brief: text, acceptanceText: lines.join("\n"),
  })));
  const press = (name: string) => act(async () => { buttonNamed(dom, name)!.dispatchEvent(new MiniEvent("click")); });
  const marked = () => dom.document.querySelectorAll("mark").map(m => [m.getAttribute("data-privacy-kind"), m.textContent]);
  try {
    await render(brief, checks);
    expect(marked()).toEqual([]);
    await press("Preview public request");
    expect(marked()).toEqual([
      ["home-path", "/Users/alex.rivera/Documents/q4.md"], ["email", "alex.rivera@example.test"],
      ["home-path", "/home/samira/work/checklist.txt"], ["home-path", "~/exports/summary.csv"],
      ["email", "jordan+qa@fictional.invalid"],
    ]);
    expect(dom.document.body.textContent).toContain(brief);
    expect(dom.document.querySelector("em")).toBeNull();
    expect(dom.document.querySelectorAll("li").map(li => li.textContent)).toEqual(checks);
    await render("Write a guide to fictional shipping routes.", ["Use headings"]);
    expect(marked()).toEqual([]);
    expect(dom.document.body.textContent).toContain("No likely email addresses or home folder paths");
    await press("Return to edit");
    expect(dom.document.body.textContent).not.toContain("Use headings");
    await press("Preview public request");
    expect(dom.document.body.textContent).toContain("Use headings");
    expect(marked()).toEqual([]);
  } finally { await act(async () => root.unmount()); }
});
