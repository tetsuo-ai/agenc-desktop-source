import { expect, it, vi } from "vitest";
import { spawnPiped } from "./pipedProcess.js";

/** What a program printed, line by line, up to its exit. */
async function linesOf(program: string, start = spawnPiped): Promise<string[]> {
  const child = start(process.execPath, ["-e", program], { cwd: process.cwd(), env: {} });
  const lines: string[] = [];
  child.onLine(line => lines.push(line));
  await new Promise<void>(resolve => child.onExit(() => resolve()));
  await new Promise(resolve => setTimeout(resolve, 50));
  return lines;
}

// Text copied from a web page or a document can hold U+2028 or U+2029. JSON leaves both as they are inside a text.
it("hands on a message with a line separator in its text as one line", async () => {
  const message = { type: "assistant", text: "first second third" };
  const lines = await linesOf(`process.stdout.write(${JSON.stringify(JSON.stringify(message))} + "\\n")`);
  expect(lines.map(line => JSON.parse(line))).toEqual([message]);
});

it("keeps a character that arrives in two pieces, a line ending of either kind and a last line without one", async () => {
  const lines = await linesOf(`
    const bytes = Buffer.from("a é b\\r\\n\\nlast");
    process.stdout.write(bytes.subarray(0, 3));
    setTimeout(() => process.stdout.write(bytes.subarray(3)), 40);`);
  expect(lines).toEqual(["a é b", "", "last"]);
});

vi.mock("node:child_process", async original => {
  const child = await original<typeof import("node:child_process")>();
  return { ...child, spawn: vi.fn(child.spawn) };
});

it("starts the connected chat helper without a Windows console or a detached group", async () => {
  const { spawn } = await import("node:child_process");
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    vi.resetModules();
    const windows = await import("./pipedProcess.js");
    expect(await linesOf('console.log("ready")', windows.spawnPiped)).toEqual(["ready"]);
    expect(vi.mocked(spawn).mock.calls.at(-1)?.[2]).toMatchObject({ windowsHide: true, detached: false });
  } finally { Object.defineProperty(process, "platform", original); vi.resetModules(); }
});
