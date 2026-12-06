import { describe, expect, it } from "vitest";
import { coreNoFsWriteReason, isDesktopMarketAttestation, type MarketAttestationContext } from "./marketToolAttestation.js";
import { MARKET_TOOL_NAMES } from "./marketTools.js";

const server = "agenc-desktop-control";
const chat: MarketAttestationContext = { attachedServerName: server, permissionMode: "default", subAgent: false, routine: false };
const ask = (tool: string, extra: Record<string, unknown> = {}) => ({
  toolName: `mcp.${server}.${tool}`,
  permissions: ["tool.use", "mcp_no_fs_writes"],
  reason: coreNoFsWriteReason(server, tool),
  input: { action: "create" },
  ...extra,
});

describe("Desktop answers Core's no-file-write question for its own Market tools", () => {
  it("repeats Core's reason word for word (runtime/src/tools/runtimes/mcp-filesystem-approval.ts at f011653fd)", () => {
    // The renderer's "Write targets unknown" line matches the same sentence (PermissionDialog.tsx).
    expect(coreNoFsWriteReason(server, "market_offer")).toBe(
      "Approve only if you trust this tool to perform no filesystem writes. AgenC cannot determine write targets for " +
      "MCP tool \"market_offer\" on server \"agenc-desktop-control\". Allow once approves this call; allow for session " +
      "approves this tool's calls for this session. The current filesystem and network sandbox stays enabled.");
  });

  it("covers every Market tool in Ask and Edits modes", () => {
    for (const tool of ["market_find", "market_open_tasks", "market_hire", "market_post", "market_work", "market_review", "market_status", "market_offer"]) {
      expect(MARKET_TOOL_NAMES).toContain(tool);
    }
    for (const tool of MARKET_TOOL_NAMES) {
      expect(isDesktopMarketAttestation(ask(tool), chat)).toBe(true);
      expect(isDesktopMarketAttestation(ask(tool), { ...chat, permissionMode: "acceptEdits" })).toBe(true);
    }
  });

  it("leaves Plan mode, sub-agents and routine runs to the person", () => {
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, permissionMode: "plan" })).toBe(false);
    // A mode not read yet, or cleared while Core changes it, may be Plan: the person answers.
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, permissionMode: undefined })).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, permissionMode: "planning" as never })).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, subAgent: true })).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, routine: true })).toBe(false);
  });

  it("answers nothing when this app attached no server to the chat, or another server's tool asks", () => {
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, attachedServerName: undefined })).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer"), { ...chat, attachedServerName: "" })).toBe(false);
    // A server of the same tool names configured elsewhere (a project's or a plugin's).
    const other = { ...ask("market_offer"), toolName: "mcp.someone-else.market_offer", reason: coreNoFsWriteReason("someone-else", "market_offer") };
    expect(isDesktopMarketAttestation(other, chat)).toBe(false);
  });

  it("never answers for a tool that is not a Market tool, on Desktop's server or anywhere", () => {
    for (const tool of ["terminal_run", "terminal_type", "browser_evaluate", "desktop_routine_create", "market_offerx", "market_delegate", "request_permissions"]) {
      expect(isDesktopMarketAttestation(ask(tool), chat)).toBe(false);
    }
    for (const toolName of ["exec_command", "system.bash", "Write", "Edit", "apply_patch", "WebFetch", "market_offer", `mcp.${server}.`]) {
      expect(isDesktopMarketAttestation({ ...ask("market_offer"), toolName }, chat)).toBe(false);
    }
  });

  it("never answers a request that asks for more than the no-file-write question", () => {
    const more = (permissions: unknown[]) => isDesktopMarketAttestation({ ...ask("market_offer"), permissions }, chat);
    expect(more(["tool.use"])).toBe(false);
    expect(more(["mcp_no_fs_writes"])).toBe(false);
    expect(more(["tool.use", "mcp_no_fs_writes", "run_without_sandbox"])).toBe(false);
    expect(more(["tool.use", "mcp_no_fs_writes", "single_call"])).toBe(false);
    expect(more(["tool.use", "run_without_sandbox"])).toBe(false);
    expect(more(["cross_provider_spawn"])).toBe(false);
    expect(isDesktopMarketAttestation({ ...ask("market_offer"), permissions: undefined }, chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { kind: "cross_provider_spawn" }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { fileWritePreview: { path: "a", content: "" } }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { planContent: "plan" }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { planFilePath: "/p" }), chat)).toBe(false);
  });

  it("never answers when the reason is not Core's attestation for that same tool and server", () => {
    expect(isDesktopMarketAttestation(ask("market_offer", { reason: undefined }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { reason: "Permission required to use market_offer" }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { reason: coreNoFsWriteReason(server, "market_hire") }), chat)).toBe(false);
    expect(isDesktopMarketAttestation(ask("market_offer", { reason: coreNoFsWriteReason("other", "market_offer") }), chat)).toBe(false);
  });
});
