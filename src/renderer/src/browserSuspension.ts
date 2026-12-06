/** Native browser views paint above every renderer z-index. Each covering
 * surface holds a lease; closing one must not uncover another. */
export function createBrowserSuspensionController(
  send: (suspended: boolean) => Promise<void> | void,
): { acquire: () => () => void; sync: () => void } {
  const owners = new Set<symbol>();
  let scheduled = false;
  let lastSent: boolean | undefined;
  const sync = (): void => {
    if (scheduled) return;
    scheduled = true;
    // Coalesce effect cleanup/setup (including StrictMode and modal-to-settings
    // handoff) before reporting visibility. Never flash the page between owners.
    queueMicrotask(() => {
      scheduled = false;
      const suspended = owners.size > 0;
      if (lastSent === suspended) return;
      lastSent = suspended;
      try {
        void Promise.resolve(send(suspended)).catch(() => {
          if (lastSent === suspended) lastSent = undefined;
        });
      } catch {
        if (lastSent === suspended) lastSent = undefined;
      }
    });
  };
  return {
    sync,
    acquire: () => {
      const owner = Symbol("browser cover");
      owners.add(owner);
      sync();
      return () => {
        if (owners.delete(owner)) sync();
      };
    },
  };
}
