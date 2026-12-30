import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  evidenceFileBasename,
  formatEvidenceSize,
  PublicEvidenceSummary,
  readReviewFiles,
  summarizePublicEvidenceFiles,
} from "./JobReview.js";

function syntheticFile(name: string, size: number) {
  return { name, size };
}

describe("JobReview public evidence filename summary", () => {
  it("strips POSIX and Windows local directories and displays only basenames, count, and combined size", () => {
    const files = [
      syntheticFile("/Users/alex/private/evidence/receipt.pdf", 2048),
      syntheticFile("C:\\Users\\alex\\Desktop\\audit\\notes.txt", 512),
      syntheticFile("summary.csv", 1024),
    ];

    const summary = summarizePublicEvidenceFiles(files);
    expect(summary.basenames).toEqual(["receipt.pdf", "notes.txt", "summary.csv"]);
    expect(summary.count).toBe(3);
    expect(summary.totalBytes).toBe(3584);
    expect(summary.formattedSize).toBe("3.5 KB");

    const html = renderToStaticMarkup(createElement(PublicEvidenceSummary, { files }));
    expect(html).toContain("Will share 3 files (3.5 KB total):");
    expect(html).toContain(">receipt.pdf<");
    expect(html).toContain(">notes.txt<");
    expect(html).toContain(">summary.csv<");
    expect(html).not.toContain("/Users/alex");
    expect(html).not.toContain("C:\\Users");
    expect(html).not.toContain("private/evidence");
    expect(html).not.toContain("Desktop");
  });

  it("updates cleanly across adding, replacing, removing, and cancelling selections", () => {
    // Initial empty state
    const emptyHtml = renderToStaticMarkup(createElement(PublicEvidenceSummary, { files: [] }));
    expect(emptyHtml).toContain("No public evidence files selected (0 files, 0 B).");
    expect(emptyHtml).not.toContain("<ul");

    // Adding files
    const added = [
      syntheticFile("/home/dev/work/screenshot.png", 1536),
      syntheticFile("/home/dev/work/log.txt", 512),
    ];
    const addedHtml = renderToStaticMarkup(createElement(PublicEvidenceSummary, { files: added }));
    expect(addedHtml).toContain("Will share 2 files (2 KB total):");
    expect(addedHtml).toContain(">screenshot.png<");
    expect(addedHtml).toContain(">log.txt<");
    expect(addedHtml).not.toContain("/home/dev/work");

    // Replacing selection
    const replaced = [syntheticFile("/tmp/case/revised-proof.md", 768)];
    const replacedHtml = renderToStaticMarkup(createElement(PublicEvidenceSummary, { files: replaced }));
    expect(replacedHtml).toContain("Will share 1 file (768 B total):");
    expect(replacedHtml).toContain(">revised-proof.md<");
    expect(replacedHtml).not.toContain("screenshot.png");
    expect(replacedHtml).not.toContain("log.txt");
    expect(replacedHtml).not.toContain("/tmp/case");

    // Removing / cancelling clears the summary back to 0 files
    const cancelledHtml = renderToStaticMarkup(createElement(PublicEvidenceSummary, { files: [] }));
    expect(cancelledHtml).toContain("No public evidence files selected (0 files, 0 B).");
    expect(cancelledHtml).not.toContain("revised-proof.md");
  });

  it("handles edge cases for basename extraction and byte formatting", () => {
    expect(evidenceFileBasename("plain.txt")).toBe("plain.txt");
    expect(evidenceFileBasename("/a/b/c/file.json")).toBe("file.json");
    expect(evidenceFileBasename("D:\\folder\\sub\\image.webp")).toBe("image.webp");
    expect(formatEvidenceSize(0)).toBe("0 B");
    expect(formatEvidenceSize(999)).toBe("999 B");
    expect(formatEvidenceSize(1024)).toBe("1 KB");
    expect(formatEvidenceSize(1536)).toBe("1.5 KB");
  });

  it("keeps existing readReviewFiles rules and MarketJobs decision flow unchanged", async () => {
    const nineFiles = Array.from({ length: 9 }, (_, i) => new File(["x"], `f${i}.txt`, { type: "text/plain" }));
    await expect(readReviewFiles(nineFiles)).rejects.toThrow("Choose up to eight files totaling 256 KB or less.");

    const okFiles = [new File(["hello"], "proof.txt", { type: "text/plain" })];
    const encoded = await readReviewFiles(okFiles);
    expect(encoded).toEqual([{ name: "proof.txt", base64: btoa("hello") }]);

    const marketJobs = readFileSync("src/renderer/src/components/market/MarketJobs.tsx", "utf8");
    expect(marketJobs).toContain("<PublicEvidenceSummary files={files} savedCount={references.length} />");
    expect(marketJobs).toContain("const evidence = await readReviewFiles(files);");
    expect(marketJobs).toContain('await marketCall("jobs.confirmReview"');
    expect(marketJobs).toContain("useEffect(() => { if (!fileField) setFiles([]); }, [fileField]);");
  });
});

it("counts saved and selected files together without treating missing sizes as zero", () => {
  const html = renderToStaticMarkup(createElement(PublicEvidenceSummary, {
    files: [syntheticFile("C:\\work\\chart.pdf", 1024)], savedCount: 2,
  }));
  expect(html).toContain("3 files");
  expect(html).toContain("2 saved files");
  expect(html).toContain("Total size unavailable");
  expect(html).toContain("1 KB");
  expect(html).toContain("chart.pdf");
  expect(html).not.toContain("work");
});
