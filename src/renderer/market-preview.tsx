// The Market panel on its own page.
//
// In a plain browser it runs against the pretend wallet in devMockMarket.ts.
// Under scripts/check-market-live.cjs a preload supplies the real market API,
// so the same panel drives the real wallet service in practice mode.
import { createRoot } from "react-dom/client";
import { MarketPane } from "./src/components/market/MarketPane.js";
import { MarketSettings } from "./src/components/market/MarketSettings.js";
import { createMockConnections, createMockMarket } from "./src/devMockMarket.js";
import "./styles.css";
import "./motion.css";
import "./src/look/tokens.css";
import "./src/look/frame.css";
// The chat's ticker line (its mark and ink), which Market shows while it waits.
import "./src/look/lead.css";

type MarketWindow = { agenc?: Record<string, unknown> };
const host = window as unknown as MarketWindow;
// ?look=1: the panel as the timeline switch draws it (its palette and the balance card).
const look = new URLSearchParams(location.search).get("look") === "1";
if (look) document.documentElement.classList.add("tl-motion", "tl-look");
if (host.agenc === undefined) {
  host.agenc = {
    ...createMockMarket(),
    platform: "linux",
    clipboardWrite: async () => {},
    openExternal: async () => {},
    ...(look ? { timeline: true } : {}),
  };
  // "Connect your agent" with the person's own coding agents: only with ?connect=1, so the usual check is unchanged.
  if (new URLSearchParams(location.search).get("connect") === "1") {
    const market = host.agenc as unknown as Parameters<typeof createMockConnections>[0];
    Object.assign(host.agenc, createMockConnections(market));
  }
}

// ?settings=1: Settings > Market on its own (scripts/check-job-room-download.cjs drives it with the real host).
const settings = new URLSearchParams(location.search).get("settings") === "1";

createRoot(document.getElementById("root") as HTMLElement).render(
  <main style={{ height: "100vh", overflow: "auto", background: "var(--wrapper)", ...(settings ? { padding: "24px 32px" } : {}) }}>
    {settings ? <MarketSettings /> : <MarketPane />}
  </main>,
);
