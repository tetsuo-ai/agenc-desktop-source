import type { SessionInfo } from "../../shared/types.js";
import { sessionRowTitle } from "./components/SessionMenu.js";
import type { SessionMetaMap } from "./sessionMeta.js";

const sectionTitles = {
  settings: "Settings",
  market: "Market",
  messages: "Messages",
  routines: "Routines",
  plugins: "Plugins",
} as const;

/** A section can be open while a chat is still selected behind it. */
export function windowTitle(
  view: "main" | keyof typeof sectionTitles,
  session: SessionInfo | null,
  meta: SessionMetaMap,
  compact: boolean,
): string {
  if (view !== "main") return sectionTitles[view];
  if (session === null) return "AgenC";
  return sessionRowTitle(session, meta[session.sessionId], compact).label;
}
