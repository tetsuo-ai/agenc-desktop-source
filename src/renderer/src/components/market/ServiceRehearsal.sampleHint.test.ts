import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import { SAMPLE_REQUEST_HINT, ServiceRehearsal, type Rehearse } from "./ServiceRehearsal.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mountWithFile() {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { document } = dom;
  const rehearse = vi.fn<Rehearse>(async () => ({
    pin: { digest: "fictional-digest", capabilities: 0 } as never,
    tools: [], costUsd: 0, files: [],
  }));
  const onChange = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")) as unknown as Element);
  await act(async () => { root.render(createElement(ServiceRehearsal, { rehearse, onChange, disabled: false })); });
  const input = document.querySelector("input")! as MiniElement & { files?: unknown };
  const file = new File(["print('fictional')\n"], "workflow.py", { type: "text/x-python" });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new MiniEvent("change")); });
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  return { dom, document, root, rehearse };
}

function setValue(node: MiniElement, value: string) {
  node.value = value;
  node.dispatchEvent(new MiniEvent("input"));
  node.dispatchEvent(new MiniEvent("change"));
}

describe("sample-data hint in service rehearsal", () => {
  it("shows a one-line hint recommending fictional examples and omitted personal details, tied to the sample request field", async () => {
    const { document, root } = await mountWithFile();
    expect(SAMPLE_REQUEST_HINT).toBe("Use fictional examples, and leave out personal details.");
    const hint = document.querySelector('[id="service-rehearsal-sample-hint"]');
    expect(hint).not.toBeNull();
    expect(hint!.textContent).toBe(SAMPLE_REQUEST_HINT);
    const areas = document.querySelectorAll("textarea");
    const sample = areas.find(area => area.getAttribute("aria-describedby") === "service-rehearsal-sample-hint");
    expect(sample).toBeDefined();
    expect(sample!.closest("label")!.textContent).toContain("Sample client request");
    // Only the sample request field is described by the hint.
    expect(areas.filter(area => area.getAttribute("aria-describedby") !== null)).toHaveLength(1);
    await act(async () => { root.unmount(); });
  });

  it("does not include the hint in the submitted sample text", async () => {
    const { dom, document, root, rehearse } = await mountWithFile();
    const areas = document.querySelectorAll("textarea");
    const outputs = areas.find(area => area.closest("label")!.textContent.includes("Required output filenames"))!;
    const sample = areas.find(area => area.getAttribute("aria-describedby") === "service-rehearsal-sample-hint")!;
    await act(async () => { setValue(outputs, "report.txt"); });
    await act(async () => { setValue(sample, "Summarize the fictional order for Example Cafe."); });
    const button = buttonNamed(dom, "Rehearse")!;
    expect(button).toBeDefined();
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(rehearse).toHaveBeenCalledTimes(1);
    expect(rehearse.mock.calls[0]![1]).toBe("Summarize the fictional order for Example Cafe.");
    expect(rehearse.mock.calls[0]![1]).not.toContain(SAMPLE_REQUEST_HINT);
    expect(sample.value).toBe("Summarize the fictional order for Example Cafe.");
    await act(async () => { root.unmount(); });
  });
});
