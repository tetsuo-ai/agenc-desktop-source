/**
 * Channel files as a check reads them: which feed and key a target uses, and
 * how the signed channel file and its signature are fetched and verified.
 * Nothing here touches Electron; callers pass the fetcher.
 */
import {
  channelFileName,
  decodeBase64Exact,
  parseUpdateManifest,
  validateChannelArtifacts,
  UPDATE_SIGNATURE_SUFFIX,
  UpdateVerificationError,
  verifyManifestSignature,
  type UpdateChannelKind,
  type UpdateManifest,
  type UpdateTarget,
} from "./updateManifest.js";

const MANIFEST_MAX_BYTES = 64 * 1024;
const SIGNATURE_MAX_BYTES = 256;

export interface UpdateChannel {
  readonly target: UpdateTarget;
  readonly url: string;
  readonly channel: string;
  readonly kind: UpdateChannelKind;
  /** Raw 32-byte Ed25519 public key that signed every manifest on this channel. */
  readonly publicKey: Uint8Array;
  /**
   * Where a newer version is installed from by hand. Set for targets whose
   * app cannot replace itself (macOS without a Developer ID signature): the
   * app still checks the signed feed, and its update action opens this page.
   */
  readonly downloadPage: string | null;
  /**
   * Where a newer version is installed by hand when this installation could
   * not install it itself (a .deb on a desktop with no administrator prompt).
   * Unlike downloadPage, the app still downloads and installs in place
   * whenever it can; this page is the way out when it cannot.
   */
  readonly fallbackPage?: string | null;
}

export interface FetchedBytes { readonly status: number; readonly finalUrl: string; readonly bytes: Uint8Array; }
export type ManifestFetcher = (url: string, maxBytes: number) => Promise<FetchedBytes>;

/** electron-updater's code for a feed that answered 404 for a channel file; the controller words it plainly. */
export const CHANNEL_FILE_NOT_FOUND = "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND";

/**
 * Fetches a channel file and its detached signature straight from the feed.
 * A missing channel file (404) carries CHANNEL_FILE_NOT_FOUND, an unreachable
 * feed or a server error is a plain error (a connection problem), and a
 * channel file without its signature is a verification error.
 */
export async function fetchSignedChannelFiles(
  channel: UpdateChannel,
  fetcher: ManifestFetcher,
): Promise<{ readonly manifest: FetchedBytes; readonly signature: FetchedBytes }> {
  const fileUrl = `${channel.url}${channelFileName(channel.target, channel.channel)}`;
  let manifest: FetchedBytes;
  let signature: FetchedBytes;
  try {
    [manifest, signature] = await Promise.all([fetcher(fileUrl, MANIFEST_MAX_BYTES), fetcher(`${fileUrl}${UPDATE_SIGNATURE_SUFFIX}`, SIGNATURE_MAX_BYTES)]);
  } catch (error) {
    if (error instanceof UpdateVerificationError) throw error;
    throw new Error(`The update feed could not be reached (${error instanceof Error ? error.message : String(error)})`);
  }
  if (manifest.status === 404) {
    throw Object.assign(new Error("The update feed has no channel file for this computer"), { code: CHANNEL_FILE_NOT_FOUND });
  }
  if (manifest.status !== 200) throw new Error(`The update feed answered ${manifest.status}`);
  if (signature.status === 404) throw new UpdateVerificationError("The update channel did not provide a signed manifest");
  if (signature.status !== 200) throw new Error(`The update feed answered ${signature.status} for the signature`);
  return { manifest, signature };
}

/**
 * Checks fetched channel bytes against the bundled key and parses the
 * manifest strictly. Every failure is a verification error.
 */
export function verifyChannelManifestBytes(channel: UpdateChannel, manifest: FetchedBytes, signature: FetchedBytes): UpdateManifest {
  if (channel.kind === "release" && [manifest.finalUrl, signature.finalUrl].some(url => !url.startsWith("https://"))) {
    throw new UpdateVerificationError("The update manifest was not served over HTTPS");
  }
  if (manifest.bytes.byteLength > MANIFEST_MAX_BYTES || signature.bytes.byteLength > SIGNATURE_MAX_BYTES) {
    throw new UpdateVerificationError("The update manifest is too large");
  }
  let signatureBytes: Uint8Array;
  try {
    signatureBytes = decodeBase64Exact(Buffer.from(signature.bytes).toString("utf8"), 64);
  } catch {
    throw new UpdateVerificationError("The update manifest signature is malformed");
  }
  if (!verifyManifestSignature(channelFileName(channel.target, channel.channel), manifest.bytes, signatureBytes, channel.publicKey)) {
    throw new UpdateVerificationError("The update manifest signature does not match the AgenC release key");
  }
  try {
    const parsed = parseUpdateManifest(Buffer.from(manifest.bytes).toString("utf8"));
    validateChannelArtifacts(parsed, channel.target);
    return parsed;
  } catch (error) {
    throw new UpdateVerificationError(`The signed update manifest is malformed: ${error instanceof Error ? error.message : String(error)}`);
  }
}
