/**
 * Browser-style navigation for the app's home screen and chat sessions.
 *
 * `null` is the home screen, so it is a real destination rather than a
 * missing value. Session ids can disappear while they are in history (for
 * example, after deleting a session); callers provide the ids that still
 * exist when checking or moving through the stacks.
 */

export type SessionNavigationDestination = string | null;

export interface SessionNavigationHistory {
  /** Oldest to newest; the nearest back destination is at the end. */
  readonly past: readonly SessionNavigationDestination[];
  readonly current: SessionNavigationDestination;
  /** Nearest to farthest forward destination. */
  readonly future: readonly SessionNavigationDestination[];
}

export type SessionNavigationAvailability =
  | ReadonlySet<string>
  | ((sessionId: string) => boolean);

/** Maximum number of destinations retained outside the current one. */
export const SESSION_NAVIGATION_HISTORY_LIMIT = 100;

export function createSessionNavigationHistory(
  current: SessionNavigationDestination = null,
): SessionNavigationHistory {
  return { past: [], current, future: [] };
}

/** Home is always available; session destinations must still exist. */
export function isSessionNavigationDestinationAvailable(
  destination: SessionNavigationDestination,
  availability: SessionNavigationAvailability,
): boolean {
  if (destination === null) return true;
  return typeof availability === "function"
    ? availability(destination)
    : availability.has(destination);
}

export function canGoBackSessionNavigation(
  history: SessionNavigationHistory,
  availability: SessionNavigationAvailability,
): boolean {
  return findAvailableBackIndex(history.past, availability) >= 0;
}

export function canGoForwardSessionNavigation(
  history: SessionNavigationHistory,
  availability: SessionNavigationAvailability,
): boolean {
  return findAvailableForwardIndex(history.future, availability) >= 0;
}

/**
 * Visit a destination through ordinary UI navigation. The old current
 * destination becomes reachable through Back and a new branch discards the
 * forward stack, matching browser behavior.
 */
export function visitSessionNavigation(
  history: SessionNavigationHistory,
  destination: SessionNavigationDestination,
): SessionNavigationHistory {
  if (history.current === destination) return history;

  return {
    past: retainNewest(
      [...history.past, history.current],
      SESSION_NAVIGATION_HISTORY_LIMIT,
    ),
    current: destination,
    future: [],
  };
}

/**
 * Change the current destination in place. Quick-start uses `clearFuture`
 * when the home composer materializes into a new chat: Back must not lead to
 * that transient state, and the new chat starts a fresh forward branch.
 */
export function replaceSessionNavigation(
  history: SessionNavigationHistory,
  destination: SessionNavigationDestination,
  options: { readonly clearFuture?: boolean } = {},
): SessionNavigationHistory {
  const future = options.clearFuture === true ? [] : history.future;
  if (history.current === destination && future === history.future) {
    return history;
  }
  return { ...history, current: destination, future };
}

export function goBackSessionNavigation(
  history: SessionNavigationHistory,
  availability: SessionNavigationAvailability,
): SessionNavigationHistory {
  const destinationIndex = findAvailableBackIndex(
    history.past,
    availability,
  );
  if (destinationIndex < 0) {
    // A failed navigation still forgets stale ids so future checks do not
    // repeatedly scan destinations that can never be opened.
    return history.past.length === 0 ? history : { ...history, past: [] };
  }

  const nextFuture = isSessionNavigationDestinationAvailable(
    history.current,
    availability,
  )
    ? [history.current, ...history.future]
    : history.future;

  return {
    past: history.past.slice(0, destinationIndex),
    current: history.past[destinationIndex]!,
    future: retainOldest(
      nextFuture,
      SESSION_NAVIGATION_HISTORY_LIMIT - destinationIndex,
    ),
  };
}

export function goForwardSessionNavigation(
  history: SessionNavigationHistory,
  availability: SessionNavigationAvailability,
): SessionNavigationHistory {
  const destinationIndex = findAvailableForwardIndex(
    history.future,
    availability,
  );
  if (destinationIndex < 0) {
    return history.future.length === 0 ? history : { ...history, future: [] };
  }

  const nextPast = isSessionNavigationDestinationAvailable(
    history.current,
    availability,
  )
    ? [...history.past, history.current]
    : history.past;

  return {
    past: retainNewest(
      nextPast,
      SESSION_NAVIGATION_HISTORY_LIMIT -
        (history.future.length - destinationIndex - 1),
    ),
    current: history.future[destinationIndex]!,
    future: history.future.slice(destinationIndex + 1),
  };
}

function findAvailableBackIndex(
  destinations: readonly SessionNavigationDestination[],
  availability: SessionNavigationAvailability,
): number {
  for (let index = destinations.length - 1; index >= 0; index -= 1) {
    if (
      isSessionNavigationDestinationAvailable(destinations[index]!, availability)
    ) {
      return index;
    }
  }
  return -1;
}

function findAvailableForwardIndex(
  destinations: readonly SessionNavigationDestination[],
  availability: SessionNavigationAvailability,
): number {
  for (let index = 0; index < destinations.length; index += 1) {
    if (
      isSessionNavigationDestinationAvailable(destinations[index]!, availability)
    ) {
      return index;
    }
  }
  return -1;
}

function retainNewest<T>(values: readonly T[], limit: number): readonly T[] {
  if (limit <= 0) return [];
  return values.length <= limit ? values : values.slice(-limit);
}

function retainOldest<T>(values: readonly T[], limit: number): readonly T[] {
  if (limit <= 0) return [];
  return values.length <= limit ? values : values.slice(0, limit);
}
