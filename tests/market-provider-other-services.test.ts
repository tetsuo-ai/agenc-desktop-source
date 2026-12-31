import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ServiceView } from "../src/vendor/agenc-wallet/types.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "./helpers/mini-dom.js";

const PROVIDER = "FixtureProvider";
const SEE_ALL = "See all services from this provider";
/** The preview holds at most three, whatever the count says. */
const preview = (length: number) => Array.from({ length }, (_, n) => ({ listing: `fixture-${n}`, name: `Fixture ${n}` }));
const service = (offeredBy: { otherServiceCount?: number; otherServices: { listing: string; name: string }[] } | null | undefined, record = "ready"): ServiceView =>
  ({ provider: PROVIDER, record, offeredBy }) as unknown as ServiceView;

let dom: MiniDom;
let stop = (): void => {};
let show: (view: ServiceView) => Promise<void>;
const onProvider = vi.fn();

beforeEach(async () => {
  vi.resetModules();
  onProvider.mockClear();
  dom = installMiniDom();
  const { ServiceIdentity } = await import("../src/renderer/src/components/market/ServiceIdentity.js");
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body as unknown as Element);
  stop = () => root.unmount();
  show = (view) => act(async () => root.render(createElement(ServiceIdentity, { service: view, onProvider })));
});
afterEach(async () => {
  await act(async () => stop());
  vi.unstubAllGlobals();
});

const details = (): string => dom.document.querySelector("details")!.textContent;
const press = async (label: string): Promise<void> => {
  await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
};

it.each([
  [0, 0, "No other services from this provider"],
  [1, 1, "1 other service from this provider"],
  [3, 3, "3 other services from this provider"],
  [5, 3, "5 other services from this provider"],
])("says a count of %i in the details, with %i examples to hand", async (otherServiceCount, examples, line) => {
  await show(service({ otherServiceCount, otherServices: preview(examples) }));
  expect(details()).toBe(`DetailsProvider ID ${PROVIDER}${line}`);
});

it("says a missing count is not known, and does not count the examples instead", async () => {
  const unknown = "Number of other services from this provider not known";
  for (const offeredBy of [null, undefined, { otherServices: [] }, { otherServices: preview(3) }]) {
    await show(service(offeredBy));
    expect(details()).toBe(`DetailsProvider ID ${PROVIDER}${unknown}`);
    expect(buttonNamed(dom, SEE_ALL)).toBeUndefined();
  }
  await show(service(null, "unavailable"));
  expect(details()).toContain(unknown);
});

it("says nothing about the count while the provider is being read", async () => {
  await show(service(null, "loading"));
  expect(details()).toBe(`DetailsProvider ID ${PROVIDER}`);
});

it("offers See all only above three other services, and both actions open the provider", async () => {
  for (const otherServiceCount of [0, 1, 3]) {
    await show(service({ otherServiceCount, otherServices: preview(otherServiceCount) }));
    expect(buttonNamed(dom, SEE_ALL)).toBeUndefined();
  }
  await show(service({ otherServiceCount: 4, otherServices: preview(3) }));
  expect(buttonNamed(dom, SEE_ALL)).toBeDefined();
  await show(service({ otherServiceCount: 5, otherServices: preview(3) }));
  await press(SEE_ALL);
  expect(onProvider.mock.calls).toEqual([[PROVIDER]]);
  await press(PROVIDER);
  expect(onProvider.mock.calls).toEqual([[PROVIDER], [PROVIDER]]);
});

it("keeps Report beside the listing link, never as a line of its own above the request", async () => {
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { ServiceIdentity } = await import("../src/renderer/src/components/market/ServiceIdentity.js");
  const draw = (listingUrl: string | null, report: boolean) => renderToStaticMarkup(createElement(ServiceIdentity, {
    service: { ...service(null), ...(listingUrl && { listingUrl }) }, onProvider, ...(report && { report: createElement("button", {}, "Report") }) }));
  expect(draw("https://agenc.ag/listings/fixture", true)).toContain("Open listing on agenc.ag</button><button>Report</button></div>");
  expect(draw(null, true)).toContain('<div class="market-listing-links"><button>Report</button></div>');
  expect(draw(null, false)).not.toContain("market-listing-links");
});
