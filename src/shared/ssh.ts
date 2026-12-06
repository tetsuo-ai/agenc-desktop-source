export interface SshHostInput { label: string; target: string; port?: number; coreHome?: string }
export interface SshHost extends SshHostInput { id: string; status: "disconnected" | "connecting" | "connected" | "error"; error: string | null }
export interface SshSession { sessionId: string; title: string; workspaceId: string; status: string }
export interface SshTranscript { sessionId: string; messages: { role: string; text: string; clientMessageId?: string }[]; activeTurnId: string | null }
export interface SshApproval { sessionId: string; requestId: string; toolName: string; reason: string; input: string }
export interface SshSessionRef { hostId: string; sessionId: string }
export function createSshApi(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>) {
  return {
    sshList: () => invoke("agenc:sshList") as Promise<SshHost[]>,
    sshAdd: (input: SshHostInput) => invoke("agenc:sshAdd", input) as Promise<SshHost>,
    sshConnect: (hostId: string) => invoke("agenc:sshConnect", hostId) as Promise<SshHost>,
    sshDisconnect: (hostId: string) => invoke("agenc:sshDisconnect", hostId) as Promise<SshHost>,
    sshDelete: (hostId: string) => invoke("agenc:sshDelete", hostId) as Promise<void>,
    sshSessions: (hostId: string) => invoke("agenc:sshSessions", hostId) as Promise<{ sessions: SshSession[] }>,
    sshTranscript: (input: SshSessionRef) => invoke("agenc:sshTranscript", input) as Promise<SshTranscript>,
    sshSend: (input: SshSessionRef & { text: string; clientMessageId: string }) => invoke("agenc:sshSend", input) as Promise<void>,
    sshCancel: (input: SshSessionRef) => invoke("agenc:sshCancel", input) as Promise<void>,
    sshApprovals: (hostId: string) => invoke("agenc:sshApprovals", hostId) as Promise<SshApproval[]>,
    sshApprove: (input: SshSessionRef & { requestId: string; allow: boolean }) => invoke("agenc:sshApprove", input) as Promise<void>,
  };
}
export type SshApi = ReturnType<typeof createSshApi>;
