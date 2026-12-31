/**
 * The cards name a tool in plain words, from one table. Core's ids
 * (exec_command, apply_patch, mcp.github.create_issue) stay one hover away on
 * the chip and never reach the text.
 */
import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

// The sheet portals into document.body; render it in place for markup checks.
vi.mock("react-dom", async (original) => ({
  ...await original<typeof import("react-dom")>(),
  createPortal: (node: ReactNode) => node,
}));

import type { PendingPermission } from "../src/shared/types.js";
import {
  isDefaultPermissionReason,
  toolDisplayName,
  toolRequestPhrase,
  withPlainToolName,
} from "../src/shared/toolNames.js";
import { subAgentRequestTitle } from "../src/shared/subAgentApproval.js";
import { PermissionDialog } from "../src/renderer/src/components/PermissionDialog.js";

afterEach(() => { vi.unstubAllGlobals(); });

describe("a tool's plain name", () => {
  it.each([
    ["exec_command", "Run a command"],
    ["functions.exec_command", "Run a command"],
    ["system.bash", "Run a command"],
    ["Bash", "Run a command"],
    ["write_stdin", "Run a command"],
    ["FileRead", "Read a file"],
    ["Read", "Read a file"],
    ["system.listDir", "List a folder"],
    ["Write", "Write a file"],
    ["Edit", "Edit a file"],
    ["apply_patch", "Edit a file"],
    ["NotebookEdit", "Edit a file"],
    ["Grep", "Search files"],
    ["system.glob", "Search files"],
    ["WebFetch", "Fetch a web page"],
    ["web_fetch", "Fetch a web page"],
    ["WebSearch", "Search the web"],
    ["system.delete", "Delete a file"],
    ["system.move", "Move a file"],
    ["system.mkdir", "Create a folder"],
  ])("names %s %s", (id, name) => {
    expect(toolDisplayName(id)).toBe(name);
  });

  it("names an MCP tool as its server does, without the mcp.<server>. prefix", () => {
    expect(toolDisplayName("mcp.github.create_issue")).toBe("create_issue");
    expect(toolDisplayName("mcp.agenc-desktop-control.browser_evaluate")).toBe("browser_evaluate");
  });

  it("never lends a lookalike a safer label, and spells an unknown id out", () => {
    // Only exact ids match: these merely contain "read", "edit", "create" or "exec".
    expect(toolDisplayName("spreadsheet_update")).toBe("Spreadsheet update");
    expect(toolDisplayName("credit_edit")).toBe("Credit edit");
    expect(toolDisplayName("TaskCreate")).toBe("Task create");
    expect(toolDisplayName("executive_summary")).toBe("Executive summary");
    expect(toolDisplayName("mcp.sheets.read_range")).toBe("read_range");
    expect(toolDisplayName("system.gitWorktreeStatus")).toBe("Git worktree status");
    expect(toolDisplayName("kill_process")).toBe("Kill process");
  });

  it("ends a request's title in the same words", () => {
    expect(toolRequestPhrase("exec_command")).toBe("run a command");
    expect(toolRequestPhrase("apply_patch")).toBe("change a file");
    expect(toolRequestPhrase("Write")).toBe("change a file");
    expect(toolRequestPhrase("FileRead")).toBe("read a file");
    expect(toolRequestPhrase("web_fetch")).toBe("fetch a web page");
    expect(toolRequestPhrase("mcp.github.create_issue")).toBe("use create_issue");
    expect(toolRequestPhrase("system.gitWorktreeStatus")).toBe("use git worktree status");
    expect(toolRequestPhrase(undefined)).toBe("use a tool");
    expect(subAgentRequestTitle({
      toolName: "mcp.github.create_issue",
      subAgent: { sessionId: "child-1", nickname: "Braindance" },
    })).toBe("Sub-agent Braindance wants to use create_issue");
  });

  it("prints the literal MCP name each time it appears in a permission reason", () => {
    for (const name of ["cost$$", "cost$&", "cost$'end", "cost$`start"]) {
      const id = "mcp.example." + name;
      expect(withPlainToolName("Ask " + id + " about " + id + "?", id))
        .toBe("Ask " + name + " about " + name + "?");
    }
  });

  it("drops Core's reason that only restates the tool, and names the tool plainly in any other", () => {
    expect(isDefaultPermissionReason("Permission required to use exec_command", "exec_command")).toBe(true);
    expect(isDefaultPermissionReason("Permission required to use exec_command.", "exec_command")).toBe(true);
    expect(isDefaultPermissionReason("Permission required to use mcp.github.create_issue", "mcp.github.create_issue")).toBe(true);
    expect(isDefaultPermissionReason("The command needs network access", "exec_command")).toBe(false);
    expect(withPlainToolName("exec_command failed in the sandbox; run it outside?", "exec_command"))
      .toBe("Run a command failed in the sandbox; run it outside?");
    // An English word is left alone: "Read" is a tool id and a verb.
    expect(withPlainToolName("Read access to /etc is outside the project", "Read"))
      .toBe("Read access to /etc is outside the project");
  });
});

const card = (patch: Partial<PendingPermission>): PendingPermission => ({
  pendingId: "pending-1", sessionId: "chat-1", requestId: "request-1", restored: true,
  toolName: "exec_command", permissions: ["tool.use"], input: { cmd: "npm test -- --run" },
  reason: "Permission required to use exec_command", ...patch,
});

function markup(permission: PendingPermission): string {
  vi.stubGlobal("document", { body: {} });
  return renderToStaticMarkup(createElement(PermissionDialog, { permission, onRespond: () => {} }));
}

describe("the approval card", () => {
  it("names a command plainly and keeps Core's id on the chip's tooltip", () => {
    const html = markup(card({}));
    expect(html).toContain('<span class="permission-request-tool" title="exec_command">Run a command</span>');
    expect(html).not.toContain("Permission required to use");
    expect(html).not.toContain(">exec_command<");
    expect(html).toContain("npm test -- --run");
  });

  it("names an MCP tool as its server does", () => {
    const html = markup(card({
      toolName: "mcp.github.create_issue", input: { title: "Cart total rounds down" },
      reason: "Permission required to use mcp.github.create_issue",
    }));
    expect(html).toContain('title="mcp.github.create_issue">create_issue</span>');
    expect(html).not.toContain("Permission required to use");
  });

  it("keeps a reason that says more than the tool's name, in plain words", () => {
    const html = markup(card({ reason: "exec_command failed in the sandbox; run it outside?" }));
    expect(html).toContain("Run a command failed in the sandbox; run it outside?");
  });

  it("names a Goal step's command the same way", () => {
    const html = markup(card({ goalRun: { runId: "run-1", step: "plan" } }));
    expect(html).toContain("The goal&#x27;s plan step wants to run a command");
    expect(html).toContain('title="exec_command">Run a command</span>');
  });
});

describe("one table", () => {
  const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

  it("is the only place that reads a tool id for a card", () => {
    // The cards and the approval titles all ask toolNames.
    expect(read("../src/renderer/src/components/PermissionDialog.tsx")).toContain("toolDisplayName(permission.toolName)");
    expect(read("../src/renderer/src/components/EffectReviewCard.tsx")).toContain("toolDisplayName(review.toolName)");
    expect(read("../src/shared/subAgentApproval.ts")).toContain("toolRequestPhrase(permission.toolName)");
    // The notice names no tool.
    expect(read("../src/renderer/src/App.tsx")).toContain('{ body: "Approval needed" }');
    // No second MCP-prefix rule or command list of its own.
    for (const path of [
      "../src/renderer/src/effectReviewCommand.ts",
      "../src/renderer/src/components/EffectReviewCard.tsx",
      "../src/renderer/src/components/PermissionDialog.tsx",
      "../src/shared/subAgentApproval.ts",
    ]) {
      const source = read(path);
      expect(source, path).not.toMatch(/\^mcp\\\./);
      expect(source, path).not.toContain("exec_command|");
    }
  });
});
