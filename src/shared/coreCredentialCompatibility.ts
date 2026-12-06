/** Use the negotiated contract, never the server advertisement alone. */
export function supportsCredentialEnvironment(version: string | null | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "");
  return match !== null && (Number(match[1]) > 1 || (Number(match[1]) === 1 && Number(match[2]) >= 21));
}
export const LEGACY_CORE_CREDENTIAL_GUIDANCE = "This Core daemon uses an older credential protocol. Chats keep the existing tool PATH. After active tasks finish, use Restart daemon in Settings > Providers to load the bundled Core. Closing and reopening Desktop alone does not restart a separately started daemon.";
