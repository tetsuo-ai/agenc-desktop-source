import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MARKET_DELIVERY_STORE } from "../../../../shared/deliveryStore.js";
import { shownWords } from "../../../../shared/strangersWords.js";
import type { JobResult, JobView } from "../../../../vendor/agenc-wallet/types.js";
import { ContestEntries } from "./ContestEntries.js";
import { DeliveryText } from "./DeliveryText.js";
import { JobDelivery } from "./MarketJobs.js";
import { openWebAddress } from "./parts.js";
import { isWebAddress, webAddressesIn } from "./webAddress.js";

const OPENS = ["https://example.org/a,b?x=3&y=4", "HTTPS://example.org/wiki/Paris_(Texas)", "https://203.0.114.9/app", "https://münchen.example/",
  "https://example.org:8443/a", "https://[2606:4700::1111]/", "https://sub.local.example/"];
const STAYS_TEXT = ["http://example.org/", "file:///etc/hostname", "agenc://artifact/1", "https://", "https://example.org/a b",
  // A name before the host, a mark nobody sees, a turned reading direction, a backslash.
  "https://example.org@other.example/", "https://user:pass@other.example/", "https://exam​ple.org/", "https://example.org/‮gnp.exe", "https://example.org\\@other.example/",
  // This computer and the network it stands in, in every form the parser reads as one.
  "https://localhost/", "https://app.localhost:8443/", "https://router/", "https://nas.local/", "https://nas.local./", "https://db.internal/", "https://box.lan/", "https://box.home.arpa/",
  "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://0/", "https://10.1.2.3/", "https://172.16.0.1/", "https://172.31.255.1/", "https://192.168.1.1/reboot",
  "https://169.254.169.254/", "https://100.64.0.1/", "https://[::1]/", "https://[::ffff:192.168.1.1]/", "https://[fd00::1]/", "https://[fe80::1]/", "https://[2002:c0a8:101::]/"];

describe("a web address another person gave", () => {
  it("opens only when it reads as it opens and is outside the person's own network", () => {
    const openExternal = vi.fn();
    vi.stubGlobal("window", { agenc: { openExternal } });
    for (const address of [...OPENS, ...STAYS_TEXT]) openWebAddress(address);
    vi.unstubAllGlobals();
    expect(openExternal.mock.calls.flat()).toEqual(OPENS);
    expect(["https://172.32.0.1/", "https://100.128.0.1/", "https://11.0.0.1/", "https://192.169.0.1/"].every(isWebAddress)).toBe(true);
  });

  it("is found in a text by the same rule, and the text stays as it is", () => {
    const text = [...OPENS, ...STAYS_TEXT].join("\n");
    expect(webAddressesIn(text, 256).map(found => found.address).filter(address => !OPENS.includes(address))).toEqual(["https://example.org/a"]);
    const html = renderToStaticMarkup(createElement(DeliveryText, { text }));
    expect(html.replace(/<[^>]+>/g, "").replaceAll("&amp;", "&")).toBe(shownWords(text));
  });

  it("is looked for once through a text, however many beginnings it has", () => {
    for (const beginning of ["https://)", "https://a:b@c]", "https://(", "https://a.,;: "]) {
      const text = beginning.repeat(Math.ceil(1_000_000 / beginning.length));
      const at = performance.now();
      expect(webAddressesIn(text, 256)).toHaveLength(0);
      expect(performance.now() - at).toBeLessThan(4_000);
    }
  }, 120_000);
});

describe("the address a delivery came with", () => {
  const hash = "2".repeat(64);
  const job = { id: "job_1", role: "buying", status: "delivered", acceptance: [] } as unknown as JobView;
  const show = (uri: string, text: string | null = null) => renderToStaticMarkup(createElement(JobDelivery, { job, whole: "idle", onWhole: () => {},
    result: { text, uri, hash, files: [], verified: true } as unknown as JobResult }));
  const entry = (uri: string) => renderToStaticMarkup(createElement(ContestEntries, { refresh: () => {}, job: {
    id: "j1", kind: "request", role: "buying", status: "delivered", terms: { contest: { maxEntries: 2, releaseAt: 2_000_000_000 } },
    contestEntries: [{ id: "e1", worker: "W1", recipient: "R1", hash, dataHex: "00", submittedAt: 1_800_000_000, status: "submitted", text: "Entry", uri }],
  } as unknown as JobView }));
  const own = "The address is the provider&#x27;s own. It may show something different from what was delivered.";

  it("is called the delivery only when it is the marketplace's copy", () => {
    for (const kept of [`${MARKET_DELIVERY_STORE.artifactBaseUrl}/artifacts/${hash}`, `${MARKET_DELIVERY_STORE.artifactRegistryUrl}/${hash}`]) {
      expect(show(kept)).toContain("Open the delivery");
      expect(show(kept)).not.toContain(own);
      expect(entry(kept)).toContain("Open verified delivery");
      expect(entry(kept)).not.toContain(own);
    }
    for (const other of ["https://files.example/picture.png", `${MARKET_DELIVERY_STORE.artifactBaseUrl}/artifacts/${"3".repeat(64)}`, `https://files.example/artifacts/${hash}`]) {
      expect(show(other)).toContain(own);
      expect(entry(other)).toContain(own);
      expect(entry(other)).toContain(other);
      expect(entry(other)).toContain("Open the link");
      expect(entry(other)).not.toContain("Open verified delivery");
    }
  });

  it("is written out beside the agent's own entry too", () => {
    const ownEntry = (uri: string) => renderToStaticMarkup(createElement(ContestEntries, { refresh: () => {}, job: {
      id: "j2", kind: "request", role: "working", status: "delivered", result: null, terms: { contest: { maxEntries: 2, releaseAt: 2_000_000_000 } },
      contestEntries: [{ id: "e1", worker: "W1", recipient: "R1", hash, dataHex: "00", submittedAt: 1_800_000_000, status: "submitted", text: "Entry", uri }],
    } as unknown as JobView }));
    expect(ownEntry("agenc://artifact/1")).toContain("Result file agenc://artifact/1");
    expect(ownEntry("https://files.example/a.png")).not.toContain("Result file");
  });

  it("has no button that opens it when it does not read as it opens", () => {
    // "Copy address" only puts the text on the clipboard, so it is set aside here.
    const uncopied = (html: string) => html.replace(/<button type="button" class="market-button" aria-label="Copy address [^"]*">Copy address<\/button>/g, "");
    for (const address of STAYS_TEXT.filter(address => !address.includes(" "))) {
      expect(uncopied(show(address))).not.toContain("<button");
      expect(uncopied(show(address, "Text"))).not.toContain("<button");
      expect(entry(address)).not.toMatch(/Open verified delivery|Open the link/);
    }
  });
});
