// What a paired room's delivery may carry: the same files the job room's own export may, checked before the outbox.
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { checkedDelivery } from "./pairedRoom.js";

const sha = (body: Buffer) => createHash("sha256").update(body).digest("hex");
const file = (name: string, body: Buffer) => ({ name, sha256: sha(body), body: body.toString("base64") });
const delivery = (...files: ReturnType<typeof file>[]) => ({ answer: "Done.", costCents: 1, files });
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);

it("takes files a delivery can carry", () => {
  const data = checkedDelivery(delivery(file("report.csv", Buffer.from("a,b\n")), file("chart.png", png)), 10);
  expect(data.files.map((f: { name: string }) => f.name)).toEqual(["report.csv", "chart.png"]);
});

it("refuses a kind no delivery carries, a file over 256 KB, an empty file and bytes that are not what the name says", () => {
  for (const bad of [file("tool.exe", Buffer.from("MZ")), file("report.xlsx", Buffer.from("PK")), file("big.txt", Buffer.alloc(256 * 1024 + 1, 0x61)),
    file("chart.png", Buffer.from("not a picture")), file("empty.txt", Buffer.alloc(0))])
    expect(() => checkedDelivery(delivery(file("report.csv", Buffer.from("a,b\n")), bad), 10), bad.name).toThrow("The room returned invalid files.");
});

it("still refuses a wrong hash, a repeated name and a cost over the budget", () => {
  const good = file("report.csv", Buffer.from("a,b\n"));
  expect(() => checkedDelivery(delivery({ ...good, sha256: "0".repeat(64) }), 10)).toThrow("The room returned invalid files.");
  expect(() => checkedDelivery(delivery(good, { ...good, name: "REPORT.csv" }), 10)).toThrow("The room returned invalid files.");
  expect(() => checkedDelivery(delivery(good), 0)).toThrow("The room exceeded the job budget.");
});
