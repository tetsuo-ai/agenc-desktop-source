import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { CrossProviderConsentDialog } from "../../src/renderer/src/components/CrossProviderConsentDialog.js";
import { disclosure } from "./cross-provider-disclosure.js";
import "../../src/renderer/styles.css";

declare global { interface Window {
  consentRender: (pendingId?: string) => void;
  consentResponses: Array<{ pendingId: string; decision: unknown }>;
  agenc: typeof window.agenc;
} }

window.agenc = { browserSuspend: async () => {} } as typeof window.agenc;
window.consentResponses = [];
const root = createRoot(document.getElementById("root")!);
const tools = [
  ...Array.from({ length: 12 }, (_, i) => `file_tool_${i}`),
  ...Array.from({ length: 18 }, (_, i) => `mcp.agenc-desktop-control.browser_tool_${i}`),
  ...Array.from({ length: 7 }, (_, i) => `mcp.agenc-desktop-control.terminal_tool_${i}`),
  ...Array.from({ length: 15 }, (_, i) => `mcp.plugin:stonks-copilot:stonks-data.tool_${i}`),
  ...Array.from({ length: 8 }, (_, i) => `mcp.extra-server.tool_${i}`),
];
window.consentRender = (pendingId = "p1") => flushSync(() => root.render(<CrossProviderConsentDialog
  permission={{ pendingId, sessionId: "s1", requestId: "r1", kind: "cross_provider_spawn", toolName: "spawn_agent",
    permissions: [], crossProvider: { ...disclosure, tools, taskText: "Long task text.\n".repeat(100) } }}
  position={1} total={2}
  onRespond={(pendingId, decision) => window.consentResponses.push({ pendingId, decision })}
/>));
window.consentRender();
