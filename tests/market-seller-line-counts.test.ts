import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SellerTermsEditor, useSellerTerms } from "../src/renderer/src/components/market/SellerTermsEditor.js";
import { DEFAULT_SELLER_TERMS, type SellerTerms } from "../src/vendor/agenc-wallet/seller-terms.js";
import type { OfferView } from "../src/vendor/agenc-wallet/types.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

const INPUTS_LABEL = "What the buyer sends, one per line";
const OUTPUTS_LABEL = "What the seller delivers, one per line";

function makeOffer(id: string, name: string, terms: SellerTerms): OfferView {
  return {
    id,
    name,
    summary: "Short summary",
    price: { lamports: "5000000", usdCents: 50 },
    terms,
  } as unknown as OfferView;
}

describe("SellerTermsEditor input and output line counts", () => {
  let root: Root | undefined;
  let dom: MiniDom;
  let editor: ReturnType<typeof useSellerTerms>;

  afterEach(async () => {
    await act(async () => root?.unmount());
    root = undefined;
    vi.unstubAllGlobals();
  });

  function installDomWithTextarea() {
    dom = installMiniDom();
    const create = dom.document.createElement.bind(dom.document);
    dom.document.createElement = (tag: string) => {
      const el = create(tag);
      if (tag === "textarea") {
        Object.defineProperty(el, "defaultValue", {
          configurable: true,
          get: () => el.value,
          set: (value: string) => { el.value = value; },
        });
      }
      return el;
    };
    return dom;
  }

  async function mountEditor(options?: {
    offer?: OfferView;
    onSubmit?: () => void;
    rehearse?: ReturnType<typeof vi.fn>;
  }) {
    installDomWithTextarea();
    const marketCall = vi.fn();
    dom.window.agenc = { marketCall };
    const box = dom.document.body.appendChild(dom.document.createElement("div")) as MiniElement;
    root = (await import("react-dom/client")).createRoot(box as never);

    function Harness() {
      editor = useSellerTerms(options?.offer);
      const view = createElement(SellerTermsEditor, {
        editor,
        listed: false,
        disabled: false,
        ...(options?.offer && { offer: options.offer }),
        ...(options?.rehearse && { rehearse: options.rehearse as never }),
      });
      return options?.onSubmit
        ? createElement("form", { onSubmit: options.onSubmit }, view)
        : view;
    }

    await act(async () => root!.render(createElement(Harness)));
    return { box, marketCall };
  }

  function textareaFor(container: MiniElement, labelText: string): MiniElement & { value: string } {
    const label = container.querySelectorAll("label").find((node) => node.textContent.trim() === labelText);
    expect(label, `label "${labelText}"`).toBeTruthy();
    const area = label!.querySelector("textarea");
    expect(area, `textarea under "${labelText}"`).toBeTruthy();
    return area! as MiniElement & { value: string };
  }

  function countStatusFor(container: MiniElement, labelText: string): MiniElement {
    const area = textareaFor(container, labelText);
    const describedBy = area.getAttribute("aria-describedby");
    expect(describedBy, `aria-describedby for "${labelText}"`).toBeTruthy();
    const status = container.querySelector(`[id="${describedBy}"]`);
    expect(status, `count element #${describedBy} for "${labelText}"`).toBeTruthy();
    expect(status!.getAttribute("role")).toBe("status");
    return status!;
  }

  async function setLines(area: MiniElement & { value: string }, value: string) {
    await act(async () => {
      area.value = value;
      area.dispatchEvent(new MiniEvent("input"));
    });
  }

  it("shows live counts beside the input and output textareas with clean labels and no extra controls", async () => {
    const saved: SellerTerms = {
      ...DEFAULT_SELLER_TERMS,
      inputs: ["Project brief", "Reference file"],
      outputs: ["Summary"],
    };
    const { box } = await mountEditor({ offer: makeOffer("offer_1", "Brief review", saved) });

    const inputsStatus = countStatusFor(box, INPUTS_LABEL);
    const outputsStatus = countStatusFor(box, OUTPUTS_LABEL);
    expect(inputsStatus.textContent).toBe("2 input entries");
    expect(outputsStatus.textContent).toBe("1 output entry");

    const inputsField = textareaFor(box, INPUTS_LABEL).closest(".market-seller-field");
    const outputsField = textareaFor(box, OUTPUTS_LABEL).closest(".market-seller-field");
    expect(inputsField?.contains(inputsStatus)).toBe(true);
    expect(inputsField?.contains(outputsStatus)).toBe(false);
    expect(outputsField?.contains(outputsStatus)).toBe(true);
    expect(outputsField?.contains(inputsStatus)).toBe(false);

    const fieldset = box.querySelectorAll("fieldset").at(-1)!;
    expect(fieldset.querySelectorAll("button")).toHaveLength(0);
    expect(fieldset.querySelectorAll("textarea")).toHaveLength(2);
  });

  it("counts trimmed nonblank lines, handles CRLF, and updates both lists on deletion", async () => {
    const { box } = await mountEditor();
    const inputsArea = textareaFor(box, INPUTS_LABEL);
    const outputsArea = textareaFor(box, OUTPUTS_LABEL);

    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("0 input entries");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("0 output entries");

    // Blank and whitespace-only CRLF lines count as zero.
    await setLines(inputsArea, "   \r\n\t\r\n  ");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("0 input entries");
    expect(editor.terms.inputs).toEqual([]);

    // Trimmed nonblank lines with CRLF, blank gaps, and trailing newline.
    await setLines(inputsArea, "  First input  \r\n\r\n  \r\n\tSecond input\r\n");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("2 input entries");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("0 output entries");
    expect(editor.terms.inputs).toEqual(["First input", "Second input"]);

    await setLines(outputsArea, "\r\n  Report  \r\n\r\n  Checklist  \r\n  Notes\r\n");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("3 output entries");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("2 input entries");
    expect(editor.terms.outputs).toEqual(["Report", "Checklist", "Notes"]);

    // Deletion updates counts and singular/plural wording.
    await setLines(inputsArea, "  First input  \r\n");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("1 input entry");
    expect(editor.terms.inputs).toEqual(["First input"]);

    await setLines(inputsArea, "");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("0 input entries");
    expect(editor.terms.inputs).toEqual([]);

    await setLines(outputsArea, "Report\r\n");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("1 output entry");
    expect(editor.terms.outputs).toEqual(["Report"]);

    await setLines(outputsArea, "   \r\n");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("0 output entries");
    expect(editor.terms.outputs).toEqual([]);
  });

  it("tests both lists without mutating saved terms or triggering save/submit", async () => {
    const saved: SellerTerms = {
      ...DEFAULT_SELLER_TERMS,
      inputs: ["Buyer prompt"],
      outputs: ["Result file", "Notes"],
    };
    const snapshot = structuredClone(saved);
    const onSubmit = vi.fn();
    const rehearse = vi.fn();
    const offer = makeOffer("offer_saved", "Saved service", saved);
    const { box, marketCall } = await mountEditor({ offer, onSubmit, rehearse });

    const inputsArea = textareaFor(box, INPUTS_LABEL);
    const outputsArea = textareaFor(box, OUTPUTS_LABEL);

    // Formatting-only edits with spaces and CRLF preserve the saved terms and counts.
    await setLines(inputsArea, "  Buyer prompt  \r\n\r\n");
    await setLines(outputsArea, "  Result file\r\n\r\n  Notes  \r\n");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("1 input entry");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("2 output entries");
    expect(editor.terms).toEqual(snapshot);
    expect(editor.changed).toBe(false);

    // Adding and deleting draft lines updates counts without saving or mutating the saved offer.
    await setLines(inputsArea, "Buyer prompt\r\nExtra input");
    await setLines(outputsArea, "Result file");
    expect(countStatusFor(box, INPUTS_LABEL).textContent).toBe("2 input entries");
    expect(countStatusFor(box, OUTPUTS_LABEL).textContent).toBe("1 output entry");

    expect(offer.terms).toEqual(snapshot);
    expect(saved).toEqual(snapshot);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(rehearse).not.toHaveBeenCalled();
    expect(marketCall).not.toHaveBeenCalled();
  });

  it("keeps counts and ids independent across two rendered editors", async () => {
    installDomWithTextarea();
    const box = dom.document.body.appendChild(dom.document.createElement("div")) as MiniElement;
    root = (await import("react-dom/client")).createRoot(box as never);

    function TwoEditors() {
      const first = useSellerTerms(makeOffer("offer_a", "Service A", { ...DEFAULT_SELLER_TERMS, inputs: ["Alpha"], outputs: [] }));
      const second = useSellerTerms(makeOffer("offer_b", "Service B", { ...DEFAULT_SELLER_TERMS, inputs: [], outputs: ["One", "Two"] }));
      return createElement("div", null,
        createElement("div", { className: "editor-a" }, createElement(SellerTermsEditor, { editor: first, listed: false, disabled: false })),
        createElement("div", { className: "editor-b" }, createElement(SellerTermsEditor, { editor: second, listed: false, disabled: false })),
      );
    }

    await act(async () => root!.render(createElement(TwoEditors)));
    const firstBox = box.querySelector(".editor-a")!;
    const secondBox = box.querySelector(".editor-b")!;

    const firstInputStatus = countStatusFor(firstBox, INPUTS_LABEL);
    const secondInputStatus = countStatusFor(secondBox, INPUTS_LABEL);
    expect(firstInputStatus.getAttribute("id")).not.toBe(secondInputStatus.getAttribute("id"));
    expect(firstInputStatus.textContent).toBe("1 input entry");
    expect(secondInputStatus.textContent).toBe("0 input entries");
    expect(countStatusFor(firstBox, OUTPUTS_LABEL).textContent).toBe("0 output entries");
    expect(countStatusFor(secondBox, OUTPUTS_LABEL).textContent).toBe("2 output entries");

    await setLines(textareaFor(secondBox, INPUTS_LABEL), "Beta\r\nGamma");
    expect(firstInputStatus.textContent).toBe("1 input entry");
    expect(secondInputStatus.textContent).toBe("2 input entries");
  });
});
