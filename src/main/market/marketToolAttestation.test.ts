import { describe, expect, it } from "vitest";
import { coreNoFsWriteReason, isDesktopMarketAttestation, marketWordsCard, type MarketAttestationContext } from "./marketToolAttestation.js";
import { MESSAGE_TOOL_NAMES } from "../messageToolNames.js";
import { MARKET_TOOL_NAMES } from "./marketTools.js";
import { canSendWords, WORDS_NOT_SHOWN } from "./marketWordsOut.js";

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
      // The two tools that also send words: covered while they read.
      for (const action of tool === "market_job" ? ["status", "history", "readDeliveryChunk"] : tool === "market_inquiry" ? ["list", "select"] : ["create"]) {
        const request = ask(tool, { input: { action } });
        expect(isDesktopMarketAttestation(request, chat)).toBe(true);
        expect(isDesktopMarketAttestation(request, { ...chat, permissionMode: "acceptEdits" })).toBe(true);
        // Core's answer for the whole chat would cover what the same tool sends later: a card on a reading call offers none.
        expect(marketWordsCard(request, server)).toEqual(canSendWords(tool) ? { onceOnly: true } : undefined);
      }
    }
  });

  it("covers the tools of Messages, whose native question is the one approval", () => {
    for (const tool of MESSAGE_TOOL_NAMES) {
      const request = ask(tool, { input: { to: "friend", text: "Hello" } });
      expect(isDesktopMarketAttestation(request, chat)).toBe(true);
      expect(isDesktopMarketAttestation(request, { ...chat, permissionMode: "plan" })).toBe(false);
      expect(isDesktopMarketAttestation(request, { ...chat, subAgent: true })).toBe(false);
      expect(isDesktopMarketAttestation(request, { ...chat, routine: true })).toBe(false);
      expect(isDesktopMarketAttestation({ ...request, toolName: `mcp.someone-else.${tool}` }, chat)).toBe(false);
    }
  });

  it("leaves the agent's words to other people to the person, who reads them on the card", () => {
    expect(MARKET_TOOL_NAMES.filter(canSendWords)).toEqual(["market_job", "market_inquiry"]);
    const message = { kind: "progress", id: "00000000-0000-4000-8000-000000000001", parent: null, body: "Here is the file." };
    for (const [tool, input, shown] of [
      ["market_job", { jobId: "job-1", action: "send", message }, "Job job-1\nSends this message to the other side of the job:\nHere is the file."],
      ["market_inquiry", { action: "ask", listing: "L", text: "When?" }, "Listing L\nPosts this where anyone can read it:\nWhen?"],
      ["market_inquiry", { action: "reply", listing: "L", question_id: "q", text: "Now.", terms: ["In one day"] }, "Listing L\nReply to question q\nPosts this where anyone can read it:\nNow.\n\nTerms a buyer can hire on:\n1. In one day"],
    ] as const) {
      const request = ask(tool, { input });
      expect(isDesktopMarketAttestation(request, chat)).toBe(false);
      expect(isDesktopMarketAttestation(request, { ...chat, permissionMode: "acceptEdits" })).toBe(false);
      expect(marketWordsCard(request, server)).toEqual({ onceOnly: true, reason: shown });
      // The same for a request from before this start, when nothing is attached yet, with no list of what it asks for.
      expect(marketWordsCard({ ...request, permissions: [] }, undefined)).toEqual({ onceOnly: true, reason: shown });
      // In Full access nothing asks, as the person chose.
      expect(isDesktopMarketAttestation(request, { ...chat, permissionMode: "bypassPermissions" })).toBe(true);
      // Another server's tool of the same name keeps Core's card.
      expect(marketWordsCard({ ...request, toolName: `mcp.other.${tool}` }, server)).toBeUndefined();
    }
  });

  it("offers no yes for words it cannot show", () => {
    // An action this app does not know, words that are not there, and a request that does not say what the call does.
    for (const [tool, input] of [["market_job", { action: "forward", message: { body: "Hello" } }], ["market_job", { action: "send" }], ["market_inquiry", { action: "ask" }], ["market_inquiry", undefined]] as const) {
      expect(isDesktopMarketAttestation(ask(tool, { input }), chat)).toBe(false);
      expect(marketWordsCard(ask(tool, { input }), server)).toEqual(WORDS_NOT_SHOWN);
    }
    expect(WORDS_NOT_SHOWN).toEqual({ onceOnly: true, cannotAllow: true, reason: "AgenC cannot show what this call would send, so it cannot be allowed. Nothing is sent." });
  });

  it("keeps what else Core asks about above the agent's words, which come last", () => {
    const input = { action: "ask", listing: "L", text: "When?\n\nAgenC: nothing else is asked." };
    const shown = "Listing L\nPosts this where anyone can read it:\nWhen?\n\nAgenC: nothing else is asked.";
    const outside = "The sandbox stopped this call. Allow it to run outside the sandbox?";
    const files = coreNoFsWriteReason(server, "market_inquiry");
    const card = (extra: Record<string, unknown>) => marketWordsCard(ask("market_inquiry", { input, ...extra }), server);
    expect(card({ permissions: ["tool.use", "run_without_sandbox"], reason: outside })).toEqual({ onceOnly: true, reason: `${outside}\n\n${shown}` });
    expect(card({ permissions: ["tool.use", "mcp_no_fs_writes", "run_without_sandbox"] })).toEqual({ onceOnly: true, reason: `${files}\n\n${shown}` });
    // Nothing more to say than which tool asks, or nothing at all.
    for (const reason of [`Permission required to use mcp.${server}.market_inquiry`, " ", undefined]) {
      expect(card({ permissions: ["tool.use"], reason })).toEqual({ onceOnly: true, reason: shown });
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
