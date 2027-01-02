import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeliveryText } from "./DeliveryText.js";
import { describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { deliveryPreview, plainPreview, previewIsCut, roomResultPreview, submitPreview } from "./deliveryPreview.js";

it("keeps words, numbers, comparisons and indentation in generated previews", () => {
  // Repeatable combinations of Markdown, code, prose and incomplete links.
  let seed = 236;
  const draw = (n: number) => Math.floor((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) * n / 2 ** 32);
  const fragments = ["**cost**", "> 100 USD", "<=27", "x>=y", ">", "12.5", "Δ", "   a", "# Item", "中文", "x < y",
    "```Correction: 99```", "```ts", "return 3 < 5", "```", "\tdata", "__test__", "* two", "[more](", ")", "in the outbox",
    "/work/outbox/a.txt", "Files with this delivery:", "[copy](agenc://artifact/abc extra words)", "<i>tag</i>"];
  const row = "agenc://orders/42,500,WITHHOLD";
  fragments.push("order,fee_usd,license", row, row, "| cost | > 100 |", "https://example.org/a,b?x=3&y=4", "\ufeff", "\r\n", "---", "<svg/>");
  for (let i = 0; i < 2000; i++) {
    const indent = " ".repeat(1 + draw(6));
    const text = indent + Array.from({ length: 1 + draw(16) }, () => fragments[draw(fragments.length)]).join(draw(2) ? "\n  " : " ");
    for (const preview of [plainPreview, roomResultPreview, deliveryPreview]) {
      expect(preview(text)).toEqual({ text, links: [] });
      expect(preview(text, true).text).toBe(text);
    }
    const markup = renderToStaticMarkup(createElement(DeliveryText, { text }));
    const plain = markup.replace(/<span [^>]*market-inline-link[^>]*>([^<]*)<\/span>/gu, "$1");
    expect(plain).toContain(text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
    expect(markup).not.toMatch(/<button|<a |<svg|<i>/);
    expect(submitPreview({ preview: "", ownDeliveryText: text })?.text).toBe(text);
  }
});

it("opens only the exact addresses inside a selectable delivery", async () => {
  const dom = installMiniDom();
  const openExternal = vi.fn();
  dom.window.agenc = { openExternal };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    const addresses = ["https://example.org/a,b?x=3&y=4", "https://example.org/two#part",
      "HTTPS://example.org/wiki/Paris_(Texas)", "https://example.org/a?tags[]=blue",
      "https://example.org/Hello!", "https://example.org/Read", "https://example.org/More",
      ...Array.from({ length: 40 }, (_, n) => "https://example.org/source/" + n), "https://example.org/Last!"];
    const text = `  [notes](${addresses[0]})\n<svg>${addresses[1]}.</svg>\n(${addresses[2]}), [${addresses[3]}].\n  agenc://orders/42  ` +
      `[title](${addresses[4]}). “${addresses[5]}” and ${addresses[6]}…\n${addresses.slice(7).join("\n")}`;
    await act(async () => root.render(createElement(DeliveryText, { text })));
    expect(dom.document.body.textContent).toBe(text);
    const links = dom.document.querySelectorAll(".market-inline-link");
    expect(links.map(link => link.textContent)).toEqual(addresses);
    for (const link of links) {
      link.dispatchEvent(new MiniEvent("click"));
      link.dispatchEvent(new MiniEvent("keydown", { key: "Enter" }));
    }
    Object.assign(dom.window, { getSelection: () => ({ toString: () => text }) });
    links[0]!.dispatchEvent(new MiniEvent("click"));
    expect(openExternal.mock.calls).toEqual(addresses.flatMap(url => [[url], [url]]));
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("bounds the number of interactive links without losing any of a long delivery", () => {
  const text = "https://example.org/source\n".repeat(1000);
  const html = renderToStaticMarkup(createElement(DeliveryText, { text }));
  expect(html.match(/market-inline-link/g)).toHaveLength(256);
  expect(html.replace(/<[^>]+>/g, "")).toBe(text);
});

// The wallet counts a result in UTF-8 bytes, a string counts UTF-16 units. The sizes are written out,
// so the test does not repeat the encoder it checks.
describe("whether a preview with multibyte text is cut", () => {
  const samples: [name: string, preview: string, bytes: number][] = [
    ["accents", "Café déjà", 12],
    ["accents as separate marks", "Café".normalize("NFD"), 6],
    ["an emoji", "Done 🎉", 9],
    ["a joined emoji", "👩‍🚀", 11],
    ["accents and an emoji", "Résumé 📄", 13],
  ];

  it.each(samples)("knows a whole preview from a cut one: %s", (_name, preview, bytes) => {
    expect(preview.length).toBeLessThan(bytes);
    expect(previewIsCut({ preview, resultBytes: bytes })).toBe(false);
    expect(previewIsCut({ preview, resultBytes: bytes + 1 })).toBe(true);
    // The rest can be one more emoji.
    expect(previewIsCut({ preview, resultBytes: bytes + 4 })).toBe(true);
  });

  it("does not call a missing preview cut", () => {
    expect(previewIsCut({ preview: null, resultBytes: 13 })).toBe(false);
    expect(submitPreview({ preview: null })).toBeNull();
  });

  it("shows the person's own text whole, whatever the preview and the size say", () => {
    const ownDeliveryText = "Résumé 📄, déjà prêt 🎉";
    const job = { preview: "Résumé", resultBytes: 4096, ownDeliveryText };
    expect(previewIsCut(job)).toBe(false);
    expect(submitPreview(job)).toEqual({ text: ownDeliveryText, links: [] });
    // The same job without that text is cut.
    expect(previewIsCut({ preview: job.preview, resultBytes: job.resultBytes })).toBe(true);
  });
});
