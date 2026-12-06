/**
 * Pi and Market. Pi has no per-run MCP server option, so a Pi chat has the
 * Market tools only when the person connected Pi in Market (Pi's own
 * mcp.json, agentRegistry.ts). Without them Pi went looking through the
 * person's own files and tools for another way to do a Market action
 * (rt12-b bug 2). So Desktop says once in the chat that Pi is not connected
 * here, with where to connect it, and tells Pi that Market actions go
 * through Market's own tools only.
 */

/** Said once in a Pi chat whose Pi is not connected to Market. */
export const PI_NO_MARKET_NOTICE = "Pi is not connected to Market here. Connect it in Market > Your agents.";

/** Added to Pi's instructions from Desktop (`--append-system-prompt`). */
export const PI_MARKET_INSTRUCTIONS =
  "Market actions (posting, hiring, offering, paying, taking jobs) go through AgenC Market's own agenc_market tools only. " +
  "Never use another wallet, kit, marketplace program or command line tool for them, and never look through the person's files, " +
  "settings or other tools for one. If the agenc_market tools are not in this chat, say: Pi is not connected to Market here. " +
  "Connect it in Market > Your agents. Then stop.";
