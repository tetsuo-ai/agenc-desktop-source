import { act, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import {
  RehearsalResultView,
  ServiceRehearsal,
  rehearsalFileCountWords,
} from "./ServiceRehearsal.js";

type Result = Parameters<typeof RehearsalResultView>[0]["result"];

function result(files: { name: string; bytes: number; sha256: string }[]): Result {
  return {
    pin: { digest: "sha256:" + "c".repeat(64), capabilities: 0 } as unknown as Result["pin"],
    tools: ["python"],
    costUsd: 0.01,
    files,
  };
}

const A = { name: "out.txt", bytes: 12, sha256: "a".repeat(64) };
const B = { name: "report.csv", bytes: 340, sha256: "b".repeat(64) };
const C = { name: "chart.png", bytes: 5000, sha256: "d".repeat(64) };

describe("service rehearsal sample file count", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses natural wording for zero, one and several files", () => {
    expect(rehearsalFileCountWords(0)).toBe("No files");
    expect(rehearsalFileCountWords(1)).toBe("1 file");
    expect(rehearsalFileCountWords(2)).toBe("2 files");
    expect(rehearsalFileCountWords(7)).toBe("7 files");
  });

  it("shows the count for zero result files", () => {
    const html = renderToStaticMarkup(createElement(RehearsalResultView, { result: result([]) }));
    expect(html).toContain('<p class="market-rehearsal-file-count">No files</p>');
  });

  it("shows the count for one result file and keeps its name, bytes and checksum", () => {
    const html = renderToStaticMarkup(createElement(RehearsalResultView, { result: result([A]) }));
    expect(html).toContain(">1 file</p>");
    expect(html).toContain("out.txt (12 bytes)");
    expect(html).toContain(A.sha256);
  });

  it("shows the count for several result files and keeps every name, byte count and checksum", () => {
    const html = renderToStaticMarkup(createElement(RehearsalResultView, { result: result([A, B, C]) }));
    expect(html).toContain(">3 files</p>");
    for (const f of [A, B, C]) {
      expect(html).toContain(f.name + " (" + f.bytes + " bytes)");
      expect(html).toContain(f.sha256);
    }
    expect(html).toContain("Rehearsal passed.");
  });

  it("derives the count from the current result, so a new result replaces a stale count", () => {
    const before = renderToStaticMarkup(createElement(RehearsalResultView, { result: result([A, B, C]) }));
    const after = renderToStaticMarkup(createElement(RehearsalResultView, { result: result([B]) }));
    expect(before).toContain(">3 files</p>");
    expect(after).toContain(">1 file</p>");
    expect(after).not.toContain("3 files");
  });

  it("shows no count, and starts no rehearsal or network request, on render before a rehearsal", () => {
    const rehearse = vi.fn();
    const onChange = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      const html = renderToStaticMarkup(createElement(ServiceRehearsal, { rehearse, onChange, disabled: false }));
      expect(html).toContain("Rehearse a service in the job room");
      expect(html).not.toContain("market-rehearsal-file-count");
      expect(rehearse).not.toHaveBeenCalled();
      expect(onChange).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clears the prior result and file count when an edit invalidates the rehearsal", async () => {
    const first = result([A, B, C]);
    const second = result([B]);
    const rehearse = vi.fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second);
    const onChange = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const dom = installMiniDom();
    const { createRoot } = await import("react-dom/client");
    const view = dom.document.body.appendChild(dom.document.createElement("div"));
    const root = createRoot(view as unknown as Element);
    const enter = async (field: { value: string; localName: string; dispatchEvent(event: MiniEvent): boolean }, value: string) => {
      await act(async () => {
        field.value = value;
        field.dispatchEvent(new MiniEvent(field.localName === "select" ? "change" : "input"));
      });
    };
    // Hashing and rehearsal finish after the event handler returns, so poll
    // outside act(); waiting inside act() can time out before React flushes.
    const settle = async (check: () => void) => {
      await vi.waitFor(check);
    };

    try {
      await act(async () => {
        root.render(createElement(ServiceRehearsal, { rehearse, onChange, disabled: false }));
      });
      const workflow = new File(["print(1)\n"], "job.py");
      await act(async () => {
        const input = view.querySelector("input")!;
        Object.assign(input, { files: [workflow] });
        input.dispatchEvent(new MiniEvent("change"));
      });
      await settle(() => expect(view.textContent).toContain("job.py"));

      const outputs = view.querySelectorAll("textarea")[0]!;
      const sample = view.querySelectorAll("textarea")[1]!;
      await enter(outputs, "report.csv");
      await enter(sample, "Summarize the sample.");
      await act(async () => {
        buttonNamed(dom, "Rehearse")!.dispatchEvent(new MiniEvent("click"));
      });
      await settle(() => expect(view.querySelector(".market-rehearsal-file-count")?.textContent).toBe("3 files"));
      expect(view.textContent).toContain("Rehearsal passed.");
      expect(view.textContent).toContain("out.txt (12 bytes)");
      expect(onChange).toHaveBeenCalledWith(first.pin);

      await enter(sample, "Summarize a different sample.");
      expect(view.querySelector(".market-rehearsal-file-count")).toBeNull();
      expect(view.textContent).not.toContain("Rehearsal passed.");
      expect(view.textContent).not.toContain("3 files");
      expect(view.textContent).not.toContain("out.txt (12 bytes)");
      expect(onChange).toHaveBeenLastCalledWith(null);

      await act(async () => {
        buttonNamed(dom, "Rehearse")!.dispatchEvent(new MiniEvent("click"));
      });
      await settle(() => expect(view.querySelector(".market-rehearsal-file-count")?.textContent).toBe("1 file"));
      expect(view.textContent).toContain("report.csv (340 bytes)");
      expect(view.textContent).not.toContain("3 files");
      expect(view.textContent).not.toContain("out.txt (12 bytes)");
      expect(onChange).toHaveBeenLastCalledWith(second.pin);
      expect(rehearse).toHaveBeenCalledTimes(2);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
    }
  });
});
