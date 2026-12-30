import { DesktopUiPreDispatchError, desktopSettingsPatchSchema, desktopUiCommandSchema, type DesktopUiCommand } from "../../shared/desktopControl.js";
import type { AppSettings } from "./settings.js";
import type { SessionMeta, SessionMetaMap } from "./sessionMeta.js";
import type { SessionInfo } from "../../shared/types.js";

export interface DesktopUiPorts {
  settings: AppSettings;
  sessions: readonly SessionInfo[];
  meta: SessionMetaMap;
  activeSessionId: string | null;
  projects: readonly string[];
  changeSettings(next: AppSettings): boolean | void;
  changeSession(id: string, patch: SessionMeta): boolean | void;
  openSession(session: SessionInfo): void | Promise<void>;
  openSettings(section: Extract<DesktopUiCommand, { action: "settings.open" }>["section"]): void;
  openRoutines(): void;
  selectProject(cwd: string): boolean | void;
}

function persistenceReceipt(saved: boolean | void) {
  return saved === true ? { persistence: "saved" as const } : {
    persistence: "unavailable" as const,
    note: "Applied in this window, but durable storage could not be confirmed. Changes may not survive restart.",
  };
}

export function desktopUiState(ports: DesktopUiPorts) {
  // A snapshot describes existing UI state, not a newly submitted patch. An
  // old/manual out-of-range value must remain inspectable and must not turn a
  // successful unrelated mutation into an error after it has already applied.
  // Keep the same key allowlist; never expose nested data or non-JSON numbers.
  const settings = Object.fromEntries(Object.keys(desktopSettingsPatchSchema.shape).map(key => {
    const value: unknown = ports.settings[key as keyof AppSettings];
    return [key, typeof value === "string" || typeof value === "boolean" ||
      (typeof value === "number" && Number.isFinite(value)) ? value : null];
  }));
  return { settings, activeSessionId: ports.activeSessionId,
    sessions: ports.sessions.map(session => ({ sessionId: session.sessionId, title: ports.meta[session.sessionId]?.title ?? session.objective ?? "Session",
      cwd: session.cwd, status: session.status, pinned: ports.meta[session.sessionId]?.pinned === true, archived: ports.meta[session.sessionId]?.archived === true })),
    projects: ports.projects, selectedProject: ports.settings.defaultProjectMode === "none" ? null : ports.settings.defaultCwd };
}

/** Uses the same mutations as UI controls; never edits DOM or storage behind React. */
export function executeDesktopUiCommand(input: unknown, ports: DesktopUiPorts): unknown {
  const command = desktopUiCommandSchema.parse(input);
  if (command.action === "messages.active") return false;
  if (command.action === "routine.owner") throw new DesktopUiPreDispatchError("Routine ownership is established by Desktop main only.");
  if (command.action === "state") return desktopUiState(ports);
  if (command.action === "routines.open") { ports.openRoutines(); return { opened: "routines" }; }
  if (command.action === "settings.update") {
    const next = { ...ports.settings, ...command.patch };
    const saved = ports.changeSettings(next);
    return { settings: desktopUiState({ ...ports, settings: next }).settings, ...persistenceReceipt(saved) };
  }
  if (command.action === "settings.open") { ports.openSettings(command.section); return { opened: command.section ?? "general" }; }
  if (command.action === "project.select") {
    if (!ports.projects.includes(command.cwd)) throw new DesktopUiPreDispatchError("Choose a project returned by desktop_state. This operation does not register or create arbitrary folders.");
    const saved = ports.selectProject(command.cwd);
    return { selectedProject: command.cwd, appliesTo: "new sessions; existing session folders and shells are unchanged", ...persistenceReceipt(saved) };
  }
  const session = ports.sessions.find(entry => entry.sessionId === command.sessionId);
  if (!session) throw new DesktopUiPreDispatchError("Session is not owned by this Desktop. List sessions with desktop_state first.");
  if (command.action === "session.open") {
    if (ports.meta[session.sessionId]?.archived) throw new DesktopUiPreDispatchError("Unarchive the session before opening it.");
    const opened = ports.openSession(session);
    const receipt = { activeSessionId: session.sessionId };
    return opened instanceof Promise ? opened.then(() => receipt) : receipt;
  }
  const saved = ports.changeSession(session.sessionId, command.patch);
  return { sessionId: session.sessionId, ...ports.meta[session.sessionId], ...command.patch, ...persistenceReceipt(saved) };
}
