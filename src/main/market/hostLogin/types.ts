// One host-side mechanism for a harness's own official login.
//
// The seller signs in once, with the agent's own program, in the agent's own
// normal home on this computer (Claude Code's config folder or login keychain
// item, Codex's CODEX_HOME, Antigravity's keyring). A paid job uses that same
// login. AgenC code never calls the provider's OAuth endpoints, never uses the
// harness's client ID, never writes the agent's store and never keeps a refresh
// token. The host proxy reads the current access token and puts it on the room
// agent's requests in place of the room's placeholder. Renewal happens only by
// running the official program, which acts on that same store. The room holds
// a placeholder and nothing else.
export interface HostLoginCredential {
  /** Short-lived access token. Never leaves the host proxy. */
  readonly access: string;
  /** Wall clock expiry in milliseconds. */
  readonly expires: number;
  /** Stable account identity, used to refuse a changed account. */
  readonly subject: string;
  /** Antigravity: the Google Cloud project agy's own login holds (not a secret). */
  readonly project?: string;
}

/** The harness's own login was refused or removed. The seller must sign in again. */
export class LoginRefused extends Error {
  /** False when signing in again cannot help (the login is kept where Desktop cannot read it). */
  constructor(message: string, readonly signIn = true) { super(message); }
}

/**
 * The agent's own program did not run to its end to renew the login (it could not start, or did not finish in time):
 * nothing was refused, and the next check tries again. Never a reason to sign in again or choose the agent again.
 */
export class RenewalNotRun extends Error {}

export interface HostLogin {
  readonly id: HostLoginId;
  /** Read only. Null when the seller's own store holds no usable login. */
  current(): Promise<HostLoginCredential | null>;
  /** One clear line for the seller when the login cannot be read for a known reason. */
  hint?(): string | null | Promise<string | null>;
  /** Confirm the local account against the provider before saving the selection. */
  verifyIdentity?(credential: HostLoginCredential, signal: AbortSignal): Promise<void>;
  /** Forget the account seen so far: a new choice by the seller may be another account. */
  forget?(): void;
  /** Renew through the official binary acting on the seller's store. Throws LoginRefused when the login is gone. */
  renew(signal?: AbortSignal): Promise<HostLoginCredential>;
}

export type HostLoginId = "claude" | "codex" | "agy";

/** What a harness plugs into the shared mechanism. */
export interface HostRoute {
  readonly host: string;
  readonly method: "GET" | "POST";
  readonly path: RegExp;
}
