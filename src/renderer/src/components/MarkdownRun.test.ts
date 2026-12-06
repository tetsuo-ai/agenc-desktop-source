import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Markdown, RunOutputPanel } from "./Markdown.js";

const fence = (lang: string, code = "echo hello") => `\`\`\`${lang}\n${code}\n\`\`\``;
const render = (lang: string, options: Record<string, unknown> = {}) =>
  renderToStaticMarkup(createElement(Markdown, { text: fence(lang), runSessionId: "session-a", terminalAvailable: true,
    runPlatform: "linux", runShells: Object.fromEntries(["bash", "sh", "zsh", "shell", "console", "powershell", "pwsh", "ps1", "cmd", "bat"]
      .map(tag => [tag, { available: true }])), ...options }));

it("offers Run only on eligible assistant shell blocks for the platform", () => {
  for (const lang of ["bash", "sh", "zsh", "shell", "console"]) expect(render(lang)).toContain(">Run</button>");
  for (const lang of ["javascript", "powershell", "script.sh", ""]) expect(render(lang)).not.toContain(">Run</button>");
  for (const lang of ["powershell", "pwsh", "ps1", "cmd", "bat"])
    expect(render(lang, { runPlatform: "win32" })).toContain(">Run</button>");
  expect(render("bash", { runPlatform: "win32" })).not.toContain(">Run</button>");
  expect(render("bash", { runSessionId: undefined })).not.toContain(">Run</button>");
  expect(render("bash", { inertLinks: true })).not.toContain(">Run</button>");
  expect(render("bash", { terminalAvailable: false })).not.toContain(">Run</button>");
  expect(render("bash", { text: fence("bash", "echo \u202e hidden") })).toMatch(/disabled=""[^>]*>Run<\/button>/);
});

it("hides Run while the assistant message is streaming", () => {
  expect(render("bash", { live: true })).not.toContain(">Run</button>");
  expect(render("bash", { runTurnComplete: false })).not.toContain(">Run</button>");
});

it("disables Run for invisible direction and default-ignorable characters", () => {
  for (const hidden of ["\u200e", "\u200f", "\u061c", "\u200b"])
    expect(render("bash", { text: fence("bash", `echo ${hidden}hidden`) })).toMatch(/disabled=""[^>]*>Run<\/button>/);
});

it("disables Run with the named shell's unavailable reason", () => {
  expect(render("bash", { runShells: { bash: { available: false, reason: "bash is unavailable" } } }))
    .toMatch(/disabled=""[^>]*title="bash is unavailable"[^>]*>Run<\/button>/);
  expect(render("pwsh", { runPlatform: "win32", runShells: { pwsh: { available: false, reason: "pwsh.exe is unavailable" } } }))
    .toMatch(/disabled=""[^>]*title="pwsh.exe is unavailable"[^>]*>Run<\/button>/);
});

it("places Run and Copy in a header before the code and keeps code scrolling inside the block", () => {
  const html = render("bash");
  const header = html.match(/<div class="code-header">([\s\S]*?)<\/div><\/div><pre>/u);
  expect(header?.[1]).toContain("bash");
  expect(header?.[1]).toContain("class=\"code-run\"");
  expect(header?.[1]).toContain("class=\"code-copy\"");
  expect(html.indexOf("code-header")).toBeLessThan(html.indexOf("<pre>"));
  expect(html.slice(html.indexOf("<pre>"), html.indexOf("</pre>"))).not.toContain("<button");
  const css = readFileSync(resolve(import.meta.dirname, "../../styles.css"), "utf8");
  expect(css).toMatch(/\.md \.has-run > pre\s*\{[^}]*overflow-x:\s*auto/su);
  expect(css).toMatch(/\.md \.code-header \.code-actions\s*\{[^}]*position:\s*static/su);
  expect(css).toMatch(/\.md \.code-header \.code-copy\s*\{[^}]*opacity:\s*1/su);
});

it("shows the waiting hint and emphasizes Show terminal after silence or a prompt", () => {
  const panel = (text: string, startedAt: number, running = true) => renderToStaticMarkup(createElement(RunOutputPanel,
    { run: { terminalId: "tab", operationId: "run", text, startedAt, running }, runSessionId: "session" }));
  const silent = panel("", Date.now() - 2100);
  expect(silent).toContain("Waiting for input. Type in the terminal.");
  expect(silent).toContain('class="code-run-show-terminal waiting"');
  const prompt = panel("Paste your key: ", Date.now());
  expect(prompt).toContain("Waiting for input. Type in the terminal.");
  expect(panel("Starting server\n", Date.now() - 2100)).not.toContain("Waiting for input.");
  expect(panel("Paste your key: ", Date.now() - 2100, false)).not.toContain("Waiting for input.");
});
