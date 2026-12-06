import type { CrossProviderSpawnDisclosure } from "../../src/vendor/agenc-sdk/protocol.js";

export const disclosure: CrossProviderSpawnDisclosure = {
  kind: "cross_provider_spawn", provider: "deepseek", model: "deepseek-v4",
  endpoint: "https://api.deepseek.com/v1/chat/completions", billingSource: "byok",
  taskId: "task-1", taskText: "Research private details\n".repeat(20), attachments: ["diagram.png", "notes.txt"],
  workspace: "/workspace/secret", sandboxMode: "workspace-write",
  fileReadAllowlist: ["/workspace/src"], fileReadDenylist: ["/workspace/.env"],
  dataScope: "task_only", tools: ["web_search", "exec_command"], network: true, search: false,
  price: "price unknown", maxModelCalls: 8, futureToolResultsGoToProvider: true,
  scopeKey: "scope-1", payloadKey: "payload-1", denialKey: "denial-1",
};
