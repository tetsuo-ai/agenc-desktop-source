// The agreed outputs on export, and which names an agreement may carry at all: a name the room can never hand out
// is refused by the wallet's shared rule (buyer before any quote, seller before the claim), not found out after it.
import { expect, it } from "vitest";
import { checkOutputAgreement, outputAgreementFromSpec } from "../../../vendor/agenc-wallet/job-exchange.js";
import { agreedOutputProblem, deliveryFileType } from "../../../vendor/agenc-wallet/delivery-files.js";
import { checkRoomOutput } from "./jobExchange.js";

const file = (name: string, body: string) => `FILE ${name} ${Buffer.byteLength(body)}\n${Buffer.from(body).toString("base64")}\nEND\n`;
const print = (...parts: string[]) => "JOBROOM-EXPORT 1\n" + parts.join("") + "DONE\n";

it("an agreement cannot name a file no delivery can carry", () => {
  for (const name of ["report.xlsx", "Makefile", "tool.exe", "notes.docx", "photo.jpg", "Chart.PNG"]) {
    // Whatever the room exports, such a job can never be delivered.
    const exported = print(file(name, "anything"), file("extra.txt", "hello"));
    expect(checkRoomOutput(exported, { requiredFiles: [name], allowTextOnly: false }).ready).toBe(false);
    expect(checkRoomOutput(print(), { requiredFiles: [name], allowTextOnly: false }).ready).toBe(false);
    // So the agreement itself is refused, in words that name the kinds, and so is a published line that carries it.
    expect(agreedOutputProblem(name), name).not.toBeNull();
    expect(() => checkOutputAgreement({ requiredFiles: [name], allowTextOnly: false }), name)
      .toThrow(/cannot be a required file: .* A delivery carries these kinds of file: \.png, \.webp, \.pdf, \.zip, \.txt, \.md, \.csv, \.json\./);
    expect(() => outputAgreementFromSpec({ acceptance: [`Agreed outputs v1: at least one file; required files: ${name}`] }), name).toThrow();
  }
  // The four that are no delivery kind at all.
  for (const name of ["report.xlsx", "Makefile", "tool.exe", "notes.docx"]) expect(deliveryFileType(name)).toBeNull();
});

it("an agreement the room can deliver is accepted and met by the exported files", () => {
  const terms = checkOutputAgreement({ requiredFiles: ["report.csv", "notes.md"], allowTextOnly: false });
  expect(outputAgreementFromSpec({ acceptance: ["Agreed outputs v1: at least one file; required files: report.csv, notes.md"] })).toEqual(terms);
  const done = checkRoomOutput(print(file("report.csv", "a,b\n"), file("notes.md", "# Notes\n")), terms);
  expect(done.ready && done.files.map((f) => f.name)).toEqual(["report.csv", "notes.md"]);
});

it("enforces missing, oversized and wrongly typed files, and delivers files beyond the agreed list", () => {
  const terms = { requiredFiles: ["report.csv"], allowTextOnly: false };
  expect(checkRoomOutput(print(file("other.csv", "a,b\n")), terms).ready).toBe(false);
  expect(checkRoomOutput(print(file("REPORT.csv", "a,b\n")), terms).ready).toBe(false);
  // A PNG name over text bytes: wrongly typed.
  expect(checkRoomOutput(print(file("report.csv", "a,b\n"), file("chart.png", "not a picture")), terms).ready).toBe(false);
  // Size that does not match the bytes.
  expect(checkRoomOutput("JOBROOM-EXPORT 1\nFILE report.csv 999\nYSxi\nEND\nDONE\n", terms).ready).toBe(false);
  // Over 256 KB.
  expect(checkRoomOutput(print(file("report.csv", "a".repeat(262145))), terms).ready).toBe(false);
  // Text before or after the print-out, or a second header: nothing is taken.
  expect(checkRoomOutput("noise\n" + print(file("report.csv", "a,b\n")), terms).ready).toBe(false);
  expect(checkRoomOutput(print(file("report.csv", "a,b\n")) + "noise\n", terms).ready).toBe(false);
  // Path names never match the FILE line.
  for (const name of ["../report.csv", "/etc/passwd", "a/report.csv", ".report.csv", "report..csv"])
    expect(checkRoomOutput(print(`FILE ${name} 4\nYSxi\nEND\n`), terms).ready, name).toBe(false);
  // Extra files are delivered with the agreed one: the agreement is a floor, not an exact list.
  const extra = checkRoomOutput(print(file("report.csv", "a,b\n"), file("extra.txt", "hello")), terms);
  expect(extra.ready && extra.files.map((f) => f.name)).toEqual(["report.csv", "extra.txt"]);
  // Text only agreed: files still go out.
  const textOnly = checkRoomOutput(print(file("extra.txt", "hello")), { requiredFiles: [], allowTextOnly: true });
  expect(textOnly.ready && textOnly.files.length).toBe(1);
});

it("checks both authenticated private pointer versions with the worker's exact digest format", async () => {
  const { validProtectedDelivery } = await import("./jobExchange.js");
  for (const version of [1,2]) {
    const pointer = `agenc.private-output.v${version}:` + "b".repeat(64);
    expect(validProtectedDelivery(pointer)).toBe(true);
    for (const other of [pointer+"\n",pointer.slice(0,-1),pointer.replace(".v"+version,".v3")])
      expect(validProtectedDelivery(other)).toBe(false);
  }
});
