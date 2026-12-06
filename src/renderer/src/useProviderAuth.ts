import { useEffect, useRef, useState } from "react";
import type { ProviderAuthState, SelectableAuthProvider } from "../../shared/providerAuth.js";

export type ConnectionMethod = "oauth" | "api-key";
const readableError = (error: unknown): string => (error instanceof Error ? error.message : "Could not read the connection settings.")
  .replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, "").slice(0, 300);

/** Editing a method never signs out, deletes a key or mutates a live agent. */
export function useProviderAuth(provider: SelectableAuthProvider | null, revision: string,
  enabled: boolean, onChanged?: (provider: SelectableAuthProvider) => Promise<void> | void) {
  const [state, setState] = useState<ProviderAuthState | null>(null);
  const [method, setMethod] = useState<ConnectionMethod | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const generation = useRef(0);
  const draft = useRef(false);
  const callback = useRef(onChanged);
  callback.current = onChanged;
  useEffect(() => {
    if (!enabled || provider === null) return;
    const epoch = ++generation.current;
    setLoading(true); setError(null); setState(null);
    void (async () => {
      try {
        const result = await window.agenc.providerAuthState(provider);
        if (generation.current !== epoch) return;
        setState(result);
        if (!draft.current) setMethod(result.effectiveMode);
      } catch (error) {
        if (generation.current === epoch) setError(readableError(error));
      } finally {
        if (generation.current === epoch) setLoading(false);
      }
    })();
    return () => { generation.current += 1; };
  }, [provider, revision, enabled, retry]);
  return {
    state, method, loading, saving, error,
    select: (next: ConnectionMethod) => { draft.current = true; setMethod(next); },
    refresh: () => setRetry(value => value + 1),
    apply: async () => {
      if (provider === null || method === null || saving || loading || state === null) return;
      const epoch = generation.current;
      setSaving(true); setError(null);
      try {
        const result = await window.agenc.setProviderAuthMode(provider, method);
        if (epoch === generation.current) setState(result);
        // The preference can finish saving after this row closes. Other model
        // pickers still need invalidation even if this row no longer renders.
        await callback.current?.(provider);
      } catch (error) {
        if (epoch === generation.current) setError(readableError(error));
      } finally {
        setSaving(false);
      }
    },
  };
}
