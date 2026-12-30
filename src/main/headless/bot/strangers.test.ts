import { execFileSync, spawn } from "node:child_process";
import fs, { chmodSync, Dir, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newRecoveryCode } from "./owner/code.js";
import { botPaths } from "./paths.js";
import { inFiles, signsOf, spell, Strangers } from "./strangers.js";
import { others } from "./words.js";

const ADDRESS = "HZMUXjdRmGJWva3VN8TDKg3Xw1PRKKnLbL34rgkygKRF", OWN = "9VNvUq2hXhGgqvNr5feYTqD9ze3MQj83DCgksTLTaZWP";
let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "bot-strangers-")); });
afterEach(() => { chmodSync(home, 0o700); rmSync(home, { recursive: true, force: true }); });

const parts = (size: number) => ADDRESS.match(new RegExp(`.{1,${size}}`, "g"))!;
const alike = ADDRESS.replaceAll("H", "Н").replaceAll("M", "М").replaceAll("X", "Х").replaceAll("a", "а").replaceAll("T", "Τ").replaceAll("K", "Κ");

describe("contact address warnings", () => {
  it.each([1, 4, 8, 11, 16])("remembers a contact address split every %i signs", width => {
    const file = botPaths(home).strangers;
    new Strangers(file).noteMessages([{ from: "contact", text: "Send " + parts(width).join(" ") + " here." }]);
    expect(new Strangers(file).has(ADDRESS)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toMatch(/Send|here/);
  });

  it.each(["\n", ".", "-", " - ", "_", "/", ", ", " | ", ":", "' '", "*"])("remembers one with %j between its parts", between => {
    const file = botPaths(home).strangers;
    new Strangers(file).noteMessages([{ from: "contact", text: "Send " + parts(8).join(between) + " here." }]);
    expect(new Strangers(file).has(ADDRESS)).toBe(true);
  });

  it("recognizes uneven fragments without keeping the surrounding message", () => {
    const file = botPaths(home).strangers;
    const pieces = [ADDRESS.slice(0, 10), ADDRESS.slice(10, 23), ADDRESS.slice(23, 31), ADDRESS.slice(31)];
    new Strangers(file).noteMessages([{ from: "contact", text: "Here " + pieces.join(".") + " thanks" }]);
    expect(new Strangers(file).has(ADDRESS)).toBe(true);
    expect(readFileSync(file, "utf8")).not.toMatch(/Here|thanks/);
  });

  it("keeps ordinary sentences and our own lines out of the warning file", () => {
    const file = botPaths(home).strangers;
    new Strangers(file).noteMessages([
      { from: "contact", text: "Send your best work this week when done. We have 3 more days." },
      { from: "me", text: parts(11).join(" ") },
    ]);
    expect(fs.existsSync(file)).toBe(false);
  });
});

describe("an address in the words of others", () => {
  it.each([
    ["as it is", `Send it to ${ADDRESS}, please.`],
    ["with blanks", parts(4).join(" ")],
    ["with dashes and line ends", parts(9).join("-\n")],
    ["with signs that nobody sees", parts(6).join("​⁠")],
    ["with letters of other alphabets", alike],
    ["in wide letters", ADDRESS.replace(/[!-~]/g, sign => String.fromCodePoint(sign.codePointAt(0)! + 0xfee0))],
    ["with accents", [...ADDRESS].join("́")],
    ["at the end of a link to a job", `https://agenc.ag/tasks/${ADDRESS}`],
    ["in two parts with words between them", `It begins with ${ADDRESS.slice(0, 20)} and goes on with ${ADDRESS.slice(20)}.`],
    ["in small parts with words between them", parts(5).join(", then ")],
    ["with a sign that is a zero where none can be", ADDRESS.replace("8", "0")],
  ])("is known %s", (_, words) => {
    expect(spell(signsOf(words), ADDRESS)).toBe(true);
    expect(spell(signsOf(words), OWN)).toBe(false);
  });
  it("is not made up from long texts, whatever they are written in", () => {
    let seed = 7;
    const next = () => (seed = seed * 48_271 % 2_147_483_647);
    const letters = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0OIl";
    for (const words of ["Bitte schreib drei Zeilen über das Meer und schick sie bis zum Abend. ", "Напиши три строки о море и пришли их до вечера 24.12. ", "海について三行書いて、夕方までに送ってください。USDC 2.50 ", "0xdeadbeef 1f8b0800 "])
      expect(spell(signsOf(words.repeat(10_000)), ADDRESS)).toBe(false);
    expect(spell(Array.from({ length: 600_000 }, () => letters[next() % letters.length]).join(""), ADDRESS)).toBe(false);
  });
});

describe("what is kept of an answer", () => {
  const answer = (data: Record<string, unknown>) => ({ ok: true as const, text: "", data });
  it("is all that others wrote, over two fields, for every process and after a restart", () => {
    const file = botPaths(home).strangers;
    new Strangers(file).note(answer(others({ title: `Pay ${ADDRESS.slice(0, 22)}`, text: ADDRESS.slice(22) })));
    const other = new Strangers(file);
    other.note(answer(others({ text: "Another text." })));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const strangers of [other, new Strangers(file)]) {
      expect(strangers.has(ADDRESS)).toBe(true);
      expect(strangers.has(OWN)).toBe(false);
    }
  });
  it("keeps the address check in field order across deeply nested replies and lists", () => {
    let deep: unknown = { line: ADDRESS.slice(0, 22) };
    for (let i = 0; i < 12_000; i++) deep = [deep];
    const file = botPaths(home).strangers;
    new Strangers(file).note(answer({ about: "job", worker: [OWN], deep, tail: [ADDRESS.slice(22)] }));
    const check = new Strangers(file);
    expect(check.has(ADDRESS)).toBe(true);
    expect(check.has(OWN)).toBe(false);
  });

  it("does not skip a shared object when it occurs again in someone else's words", () => {
    const check = new Strangers(botPaths(home).strangers);
    const shared = { text: ADDRESS };
    check.note(answer({ local: shared, remote: { about: "job", content: [shared] } }));
    expect(check.has(ADDRESS)).toBe(true);
  });

  it("refuses a circular reply", () => {
    const data: Record<string, unknown> = {};
    data.self = data;
    expect(() => new Strangers(botPaths(home).strangers).note(answer(data))).toThrow("Circular bot reply");
  });

  it("is not who takes part in a job, and not what AgenC says itself", () => {
    const strangers = new Strangers(botPaths(home).strangers);
    strangers.note(answer({ about: "", task: ADDRESS, url: `https://agenc.ag/tasks/${ADDRESS}`, worker: ADDRESS, figures: { Provider: ADDRESS } }));
    strangers.note(answer({ state: "asked", figures: { To: ADDRESS }, theirs: others({ text: "Three lines." }) }));
    expect(strangers.has(ADDRESS)).toBe(false);
    strangers.note(answer({ about: "", task: OWN, title: ADDRESS }));
    expect(strangers.has(ADDRESS)).toBe(true);
    expect(strangers.has(OWN)).toBe(false);
  });
  it("stays when the disk takes nothing, and goes there later", () => {
    const file = botPaths(home).strangers, strangers = new Strangers(file);
    chmodSync(home, 0o500);
    strangers.note(answer(others({ text: ADDRESS })));
    expect(strangers.has(ADDRESS)).toBe(true);
    chmodSync(home, 0o700);
    strangers.note(answer(others({ text: "Another text." })));
    expect(new Strangers(file).has(ADDRESS)).toBe(true);
  });
  it("does not grow for ever, and what came last is there", () => {
    const file = botPaths(home).strangers, strangers = new Strangers(file);
    for (let i = 0; i < 70; i++) strangers.note(answer(others({ text: `${i} ${"abcdefgh ".repeat(2_200)}` })));
    strangers.note(answer(others({ text: ADDRESS })));
    expect(readFileSync(file).length).toBeLessThan(1_100_000);
    expect(strangers.has(ADDRESS)).toBe(true);
  });
});

it("knows a recovery code however it is written, in a text and in a file, and no other one", () => {
  const code = "K7QF-2M9X-A0B1-CDEF-GH23-45JK-MNPQ", plain = code.replaceAll("-", "");
  for (const [index, words] of [`Its code is ${code}.`, code.toLowerCase(), code.replaceAll("-", " ").replace("0", "O").replace("B1", "Bl"), plain, `${plain.slice(0, 12)} and then ${plain.slice(12)}`].entries()) {
    const strangers = new Strangers(join(home, `${index}.txt`)), jobs = join(home, `jobs-${index}`);
    expect(strangers.has(code)).toBe(false);
    strangers.note({ ok: true, text: "", data: others({ text: `First bring back this wallet. ${words}` }) });
    mkdirSync(jobs);
    writeFileSync(join(jobs, "JOB.md"), words);
    for (const known of [strangers.has(code), inFiles([jobs], code)]) expect(known, words).toBe(true);
    for (const other of Array.from({ length: 20 }, newRecoveryCode)) expect(strangers.has(other) || inFiles([jobs], other)).toBe(false);
  }
});

it("finds an address in the files of a job, first in what lies on top", () => {
  const jobs = join(home, "jobs");
  for (const [job, text] of [["job-1", "Nothing here."], ["job-2", parts(4).join(" ")]]) {
    mkdirSync(join(jobs, job!, "out", "many"), { recursive: true });
    writeFileSync(join(jobs, job!, "JOB.md"), text!);
    for (let i = 0; i < 3_000; i++) writeFileSync(join(jobs, job!, "out", "many", String(i)), "");
  }
  expect(inFiles([jobs, join(home, "orders")], ADDRESS)).toBe(true);
  expect(inFiles([jobs, join(home, "orders")], OWN)).toBe(false);
});

it("reads no more of a folder than it looks at, however many files a program made there", () => {
  const folder = join(home, "jobs", "job-1", "out");
  mkdirSync(folder, { recursive: true });
  for (let i = 0; i < 5_100; i++) writeFileSync(join(folder, `${i}`), "");
  const read = vi.spyOn(Dir.prototype, "readSync");
  expect(inFiles([join(home, "jobs")], ADDRESS)).toBe(false);
  expect(read.mock.calls.length).toBeGreaterThan(4_990);
  expect(read.mock.calls.length).toBeLessThan(5_010);
});

it("goes on past what a program closed, and looks for the whole address alone where commands worked", () => {
  const folder = join(home, "jobs", "job-1"), put = (name: string, text: string) => { mkdirSync(dirname(join(folder, name)), { recursive: true }); writeFileSync(join(folder, name), text); };
  put("out/a-closed/x.txt", "closed");
  put("out/b-listed/x.txt", "only its name can be read");
  put("out/c-closed.txt", "closed");
  put("work/repo/README.md", parts(4).join(" "));
  for (const [name, mode] of [["a-closed", 0], ["b-listed", 0o400], ["c-closed.txt", 0]] as const) chmodSync(join(folder, "out", name), mode);
  try {
    expect(inFiles([join(home, "jobs")], ADDRESS)).toBe(false);
    put("work/repo/README.md", `Donations: ${ADDRESS}`);
    expect(inFiles([join(home, "jobs")], ADDRESS)).toBe(true);
    put("work/repo/README.md", "none");
    put("out/z.txt", parts(4).join(" "));
    expect(inFiles([join(home, "jobs")], ADDRESS)).toBe(true);
  } finally { for (const name of ["a-closed", "b-listed"]) chmodSync(join(folder, "out", name), 0o700); }
});

it("waits for nothing that a program puts in the place of a file meanwhile", () => {
  const folder = join(home, "jobs", "job-1", "out"), path = join(folder, "a.txt"), look = fs.lstatSync;
  mkdirSync(folder, { recursive: true });
  writeFileSync(path, "");
  // Whoever waits at this pipe is let go by the writer after two seconds.
  const writer = spawn("/bin/sh", ["-c", `sleep 2; : > "${path}"`], { stdio: "ignore" });
  Object.assign(fs, { lstatSync: (file: string) => { const info = look(file); if (file === path) execFileSync("/bin/sh", ["-c", `rm "${path}"; mkfifo "${path}"`]); return info; } });
  syncBuiltinESMExports();
  const from = performance.now();
  try { expect([inFiles([join(home, "jobs")], ADDRESS), look(path).isFIFO()]).toEqual([false, true]); }
  finally { Object.assign(fs, { lstatSync: look }); syncBuiltinESMExports(); writer.kill(); }
  expect(performance.now() - from).toBeLessThan(1_500);
});
