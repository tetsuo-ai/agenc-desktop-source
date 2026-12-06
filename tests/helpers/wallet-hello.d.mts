export function walletHello(): (
  message: Record<string, unknown>, credential: string | undefined, send: (frame: unknown) => void,
) => { agentId: string | null } | null;
