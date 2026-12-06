/**
 * A provider key that new sessions do not get, and why. Names only: it
 * crosses into the renderer and never carries a value.
 * - saved: a key saved in the app, while the environment the app started
 *   with sets a base URL for its provider.
 * - alias: Core would pair this key with a base URL set for another of the
 *   provider's keys.
 * - shared: another provider pairs this key with a base URL, and a provider
 *   without one would send it to its public endpoint.
 */
export interface WithheldProviderKey {
  readonly key: string;
  /** Providers whose sessions read this key. */
  readonly providers: readonly string[];
  readonly reason: "saved" | "alias" | "shared";
  /** The base URL variable involved. */
  readonly variable: string;
  /** The key that goes with `variable`. */
  readonly partnerKey?: string;
  /** For "alias": this key's own base URL, which Core would pass over. */
  readonly ownUrl?: string;
}
