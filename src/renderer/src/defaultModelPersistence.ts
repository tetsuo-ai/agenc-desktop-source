export interface DefaultModelPersistenceActions {
  readonly setDefaultModel: () => Promise<void>;
  readonly setReasoningEffort: () => Promise<void>;
  readonly reloadDaemon: () => Promise<void>;
}

/** Keep the remembered value retryable until its configuration write succeeds. */
export async function persistReasoningEffort(value: string, write: (value: string) => Promise<void>, commit: (value: string) => void): Promise<void> {
  await write(value);
  commit(value);
}

/** Persist the paired defaults and compatible effort before one live reload. */
export async function persistDefaultModelAndEffort(
  actions: DefaultModelPersistenceActions,
): Promise<void> {
  await actions.setDefaultModel();
  await actions.setReasoningEffort();
  await actions.reloadDaemon();
}

/**
 * Whether a provider may be written into the daemon's config as the default
 * for every new session.
 *
 * Trying a provider is not the same as having one. Settings used to persist
 * the choice before anything checked it, so an attempt at a provider with no
 * credential left the daemon pointed there and every session — including a
 * turn already running — went out on it (#184).
 *
 * An unreadable status is not a refusal: if the daemon cannot be asked, the
 * write proceeds as it always did rather than making the app unusable.
 */
export function providerCanBeDefault(
  status: readonly { readonly provider: string; readonly usable: boolean }[] | undefined,
  provider: string,
): boolean {
  if (status === undefined) return true;
  const entry = status.find((candidate) => candidate.provider === provider);
  return entry === undefined || entry.usable;
}
