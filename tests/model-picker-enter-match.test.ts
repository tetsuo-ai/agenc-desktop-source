import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

type Props = Record<string, unknown>;

const MODELS = [
  { id: "fake-alpha", label: "Alpha" },
  { id: "fake-beta-large", label: "Beta Large" },
  { id: "fake-beta", label: "Beta" },
  { id: "fake-gamma", label: "Gamma" },
];
const PROVIDERS = [
  { id: "prov-one", name: "One" },
  { id: "acme-plus", name: "Acme Plus" },
  { id: "acme", name: "Acme" },
  { id: "locked", name: "Locked", kind: "no key" },
];

let dom: MiniDom;
let unmount: () => void;
const onPick = vi.fn();
const onPickProvider = vi.fn();
const onClose = vi.fn();
const onTogglePin = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  dom = installMiniDom();
  dom.window.agenc = {};
  vi.clearAllMocks();
});

afterEach(() => {
  act(() => unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function mount(props: Props = {}): Promise<void> {
  const { createRoot } = await import("react-dom/client");
  const { ModelPickerDialog } = await import("../src/renderer/src/components/ModelPickerDialog.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  unmount = () => root.unmount();
  act(() => root.render(createElement(ModelPickerDialog, {
    providerName: "One",
    providerId: "prov-one",
    providers: PROVIDERS,
    models: MODELS,
    current: "fake-alpha",
    refreshing: false,
    onPick,
    onPickProvider,
    onClose,
    onTogglePin,
    ...props,
  })));
}

const input = (): MiniElement => dom.document.querySelector("input.mp-search")!;

function type(value: string): void {
  act(() => {
    input().value = value;
    input().dispatchEvent(new MiniEvent("input"));
  });
}

function enter(target: MiniElement = input(), extra: Props = {}): MiniEvent {
  const event = Object.assign(new MiniEvent("keydown", { key: "Enter" }), extra);
  act(() => {
    target.dispatchEvent(event);
    vi.advanceTimersByTime(200);
  });
  return event;
}

function click(target: MiniElement): void {
  act(() => {
    target.dispatchEvent(new MiniEvent("click"));
    vi.advanceTimersByTime(200);
  });
}

const row = (selector: string, text: string): MiniElement =>
  dom.document.querySelectorAll(selector).find(node => node.textContent.startsWith(text))!;

describe("model mode", () => {
  it.each([true, false])("picks the exact ID over an earlier prefix match (custom IDs %s)", async allowCustom => {
    await mount({ allowCustom });
    type("FAKE-BETA");
    enter();
    expect(onPick.mock.calls).toEqual([["fake-beta"]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([["gam", "fake-gamma"], ["large", "fake-beta-large"]])("picks the partial match for %s", async (query, id) => {
    await mount({ allowCustom: false });
    type(query);
    enter();
    expect(onPick.mock.calls).toEqual([[id]]);
  });

  it("stays open on a nonmatch with custom IDs off and keeps every row listed", async () => {
    await mount({ allowCustom: false });
    type("zzz");
    enter();
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(dom.document.querySelectorAll("button.mp-row.dim")).toHaveLength(MODELS.length);
  });

  it("submits the typed custom ID on a nonmatch with custom IDs on", async () => {
    await mount();
    type("  my-own-model ");
    enter();
    expect(onPick.mock.calls).toEqual([["my-own-model"]]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps the first model for an empty query", async () => {
    await mount();
    enter();
    expect(onPick.mock.calls).toEqual([["fake-alpha"]]);
  });

  it("stays open for an empty query with no models", async () => {
    await mount({ models: [] });
    enter();
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("ignores Enter during IME composition %o", async composing => {
    await mount();
    for (const query of ["fake-beta", "my-own-model"]) {
      type(query);
      enter(input(), composing);
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("blocks Enter on a focused dimmed row but keeps matching rows and the pointer", async () => {
    await mount();
    expect(enter(row("button.mp-row", "Gamma")).defaultPrevented).toBe(false);
    type("beta");
    expect(enter(row("button.mp-row", "Gamma")).defaultPrevented).toBe(true);
    expect(enter(row("button.mp-row", "Beta")).defaultPrevented).toBe(false);
    click(row("button.mp-row", "Gamma"));
    expect(onPick.mock.calls).toEqual([["fake-gamma"]]);
  });

  it("keeps pinning from the keyboard on a dimmed row", async () => {
    await mount();
    type("beta");
    enter(dom.document.querySelector('[aria-label="Show Gamma in the chip"]')!);
    expect(onTogglePin.mock.calls).toEqual([["fake-gamma"]]);
    expect(onPick).not.toHaveBeenCalled();
  });
});

describe("provider mode", () => {
  const open = (): Promise<void> => mount({ startWithProviders: true });

  it("picks the exact ID over an earlier prefix match", async () => {
    await open();
    type("acme");
    enter();
    expect(onPickProvider.mock.calls).toEqual([["acme"]]);
    expect(onPick).not.toHaveBeenCalled();
  });

  it("picks a partial match", async () => {
    await open();
    type("plus");
    enter();
    expect(onPickProvider.mock.calls).toEqual([["acme-plus"]]);
  });

  it.each([true, false])("never picks an unrelated provider or a custom ID (custom IDs %s)", async allowCustom => {
    await mount({ startWithProviders: true, allowCustom });
    type("zzz");
    enter();
    expect(onPickProvider).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(dom.document.querySelectorAll("button.mp-prow.dim")).toHaveLength(PROVIDERS.length);
  });

  it("does not pick a matching provider that has no key", async () => {
    await open();
    type("lock");
    enter();
    expect(onPickProvider).not.toHaveBeenCalled();
    expect(dom.document.querySelector("div.mp-provs")).not.toBeNull();
  });

  it("keeps the first provider for an empty query", async () => {
    await mount({ startWithProviders: true, providerId: "acme" });
    enter();
    expect(onPickProvider.mock.calls).toEqual([["prov-one"]]);
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("ignores Enter during IME composition %o", async composing => {
    await open();
    type("acme");
    enter(input(), composing);
    expect(onPickProvider).not.toHaveBeenCalled();
    expect(dom.document.querySelector("div.mp-provs")).not.toBeNull();
  });

  it("blocks Enter on a focused dimmed provider but keeps the pointer", async () => {
    await mount({ startWithProviders: true, providerId: "acme" });
    type("acme");
    expect(enter(row("button.mp-prow", "One")).defaultPrevented).toBe(true);
    expect(enter(row("button.mp-prow", "Acme")).defaultPrevented).toBe(false);
    click(row("button.mp-prow", "One"));
    expect(onPickProvider.mock.calls).toEqual([["prov-one"]]);
  });
});
