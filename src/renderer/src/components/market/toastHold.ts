/**
 * A card a chat's tool asked for reaches the queue a moment before the chat
 * map names its chat: the wallet tells the app about a new request before the
 * tool's call returns, and the tool notes the card only then (`chatCards.ts`).
 * In that moment the card over the app was added beside the card in the chat
 * and removed again within a millisecond (real test 4, tester B). So a card
 * the map does not name yet waits this long before it may float; once the map
 * names a chat for it, it never floats over that chat.
 */
export const CHAT_NOTE_WAIT_MS = 2_500;

const firstSeen = new Map<string, number>();

/** True while a card the map does not name yet is younger than `CHAT_NOTE_WAIT_MS`. */
export function holdsUnnamedCard(id: string, named: boolean, now: number, seen: Map<string, number> = firstSeen): boolean {
  if (named) return false;
  let at = seen.get(id);
  if (at === undefined) {
    at = now;
    seen.set(id, at);
    while (seen.size > 500) seen.delete(seen.keys().next().value!);
  }
  return now - at < CHAT_NOTE_WAIT_MS;
}
