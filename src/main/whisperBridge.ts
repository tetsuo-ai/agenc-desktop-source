import { z } from "zod";
import { WHISPER_CORE_UPGRADE_REQUIRED } from "../shared/whisperSetup.js";
import { WHISPER_LANGUAGES, WHISPER_MAX_PROMPT_CHARS, WHISPER_MAX_AUDIO_BYTES, isWhisperByteCount, type WhisperStatus, type WhisperTranscription, type WhisperTranscribeRequest } from "../shared/whisper.js";
import type { JsonObject } from "../vendor/agenc-sdk/protocol.js";

export interface WhisperClient {
  request(method: string, params: JsonObject): Promise<unknown>;
  close(): Promise<void>;
}
export interface WhisperHostContext {
  packaged?: boolean;
  /** Main-process validation only; never renderer-supplied diagnostics. */
  engineError?: () => string | undefined;
  /**
   * Core's install RPC reports nothing until the model is verified. This
   * watches the download it writes and calls back with the bytes on disk.
   * Started before the request is sent; returns the function that stops it.
   */
  watchInstall?: (onBytes: (receivedBytes: number) => void) => () => void;
}
type Lane = "status" | "install" | "transcribe";
type Operation = { readonly lane: Lane; readonly requestId?: string; client?: WhisperClient; stopped: boolean; abort: () => void };
const TIMEOUTS = { status: 10_000, install: 630_000, transcribe: 120_000 } as const;
// A model download can legitimately run for hours on a slow link. Once it has
// reported progress at least once, TIMEOUTS.install stops applying and the
// install is bounded by an idle limit instead (longer than Core's own 60s
// no-data limit, so Core normally reports a stall first), under a ceiling no
// report can extend.
const INSTALL_IDLE_TIMEOUT = 120_000;
const INSTALL_CEILING_TIMEOUT = 6 * 60 * 60 * 1000;
const model = z.enum(["base", "small"]);
const requestId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/u);
const request = z.object({
  requestId,
  data: z.string().min(1).max(Math.ceil(WHISPER_MAX_AUDIO_BYTES / 3) * 4),
  model,
  language: z.enum(WHISPER_LANGUAGES),
  task: z.enum(["transcribe", "translate"]).optional(),
  compute: z.enum(["auto", "cpu"]).optional(),
  prompt: z.string().max(WHISPER_MAX_PROMPT_CHARS).regex(/^[^\u0000-\u001f\u007f]*$/u).transform(value => value.trim()).optional(),
}).strict();
const status = z.object({ available: z.boolean(), reason: z.string().max(256).optional(), engine: z.literal("whisper.cpp"), optionsVersion: z.literal(1).optional(),
  models: z.array(z.object({ id: model, installed: z.boolean(), bytes: z.number().int().min(0).max(2_000_000_000) }).strict()).max(2),
}).strict().refine(value => new Set(value.models.map(item => item.id)).size === value.models.length);
const transcription = z.object({ text: z.string().max(100_000), model, provider: z.literal("local") }).strict();
const INVALID = "WHISPER_INVALID_REQUEST: Invalid local transcription request.";
const CANCELLED = "WHISPER_CANCELLED: Local transcription was cancelled.";
const UNAVAILABLE = "WHISPER_UNAVAILABLE: Local Whisper is unavailable. Check that AgenC Core is running and supports local Whisper.";
const INSTALL_TIMEOUT = "WHISPER_INSTALL_TIMEOUT: The Whisper model download stalled. Check your connection and try again.";
const PACKAGED_CORE_UNAVAILABLE = "The connected Core cannot access AgenC's bundled Whisper engine. Reconnect using Desktop's bundled Core. External Core processes are not changed automatically.";
const CORE_ERRORS: Readonly<Record<string, string>> = {
  WHISPER_ENGINE_UNAVAILABLE: "Install whisper.cpp on this computer, or configure AGENC_WHISPER_CLI on the host.",
  WHISPER_MODEL_UNAVAILABLE: "Download the selected Whisper model before starting dictation.",
  WHISPER_BUSY: "Wait for the current local Whisper operation to finish.",
  WHISPER_INVALID_ARGUMENT: "The recording or transcription options are not supported by local Whisper.",
  WHISPER_STORAGE_UNSAFE: "Whisper model storage is not secure. Check its setup in AgenC Core.",
  WHISPER_MODEL_INTEGRITY: "The Whisper model could not be verified. Download it again.",
  WHISPER_DOWNLOAD_FAILED: "The Whisper model download failed. Check your connection and try again.",
  WHISPER_TIMEOUT: "Local Whisper took too long. Try a shorter recording.",
  WHISPER_OUTPUT_LIMIT: "Local Whisper returned too much text. Try a shorter recording.",
  WHISPER_ENGINE_FAILED: "Local Whisper could not transcribe this recording. Check its engine setup.",
};

function engineUnavailableReason(context: WhisperHostContext): string {
  return context.engineError?.() ?? (context.packaged ? PACKAGED_CORE_UNAVAILABLE : CORE_ERRORS.WHISPER_ENGINE_UNAVAILABLE);
}

function parseStatus(value: unknown, context: WhisperHostContext): WhisperStatus {
  const parsed = status.parse(value);
  // A Core process may return a diagnostic containing private installation
  // paths. Status reveals capability, not raw host diagnostics.
  if (!parsed.available && context.packaged) return { ...parsed, reason: engineUnavailableReason(context) };
  const reason = parsed.reason === CORE_ERRORS.WHISPER_ENGINE_UNAVAILABLE ? CORE_ERRORS.WHISPER_ENGINE_UNAVAILABLE : "Local Whisper is not ready. Check its engine and model setup in AgenC Core.";
  return { ...parsed, ...(parsed.reason === undefined ? {} : { reason }) };
}

/** Validate the canonical WAV emitted by the recorder, before dispatch or allocation. */
export function parseWhisperRequest(input: unknown): WhisperTranscribeRequest {
  const parsed = request.safeParse(input);
  if (!parsed.success) throw new Error(INVALID);
  const { data } = parsed.data;
  if (data.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data)) throw new Error(INVALID);
  const wav = Buffer.from(data, "base64");
  if (wav.length <= 44 || wav.length > WHISPER_MAX_AUDIO_BYTES || wav.toString("base64") !== data ||
    wav.toString("ascii", 0, 4) !== "RIFF" || wav.readUInt32LE(4) !== wav.length - 8 ||
    wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16 ||
    wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16_000 ||
    wav.readUInt32LE(28) !== 32_000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
    wav.toString("ascii", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44 || (wav.length - 44) % 2 !== 0) throw new Error(INVALID);
  return parsed.data;
}

function publicError(error: unknown, context: WhisperHostContext): Error {
  const message = error instanceof Error ? error.message : "";
  // Never relay Core stderr, paths, audio or arbitrary error payloads to the renderer.
  if (message === INVALID || message === CANCELLED || message === UNAVAILABLE || message === INSTALL_TIMEOUT || message === "WHISPER_BUSY: Wait for the current local Whisper operation to finish." || message === "WHISPER_TIMEOUT: Local Whisper took too long. Try a shorter recording.") return new Error(message);
  const data = typeof error === "object" && error !== null && "data" in error ? error.data : null;
  const code = typeof data === "object" && data !== null && "code" in data && typeof data.code === "string" ? data.code : message.split(":", 1)[0];
  if (code === "REQUEST_CANCELLED") return new Error(CANCELLED);
  if (code === "WHISPER_ENGINE_UNAVAILABLE") return new Error(`${code}: ${engineUnavailableReason(context)}`);
  if (code && Object.prototype.hasOwnProperty.call(CORE_ERRORS, code)) return new Error(`${code}: ${CORE_ERRORS[code]}`);
  return new Error("WHISPER_FAILED: Local Whisper could not complete the request. Check its setup and try again.");
}

/** Separate bounded lanes; cancelling voice never interrupts a chat/control connection. */
export class WhisperBridge {
  private readonly owners = new Map<object, Map<Lane, Operation>>();
  private readonly inflight = new Set<Operation>();
  private closed = false;
  constructor(private readonly connect: (timeoutMs: number) => Promise<WhisperClient>, private readonly context: WhisperHostContext = {}) {}

  async status(owner: object): Promise<WhisperStatus> {
    const engineError = this.context.engineError?.();
    if (engineError) return { available: false, reason: engineError, engine: "whisper.cpp", models: [] };
    try { return parseStatus(await this.run(owner, "status", {}), this.context); }
    catch (error) {
      if (error instanceof Error && error.message === CANCELLED) throw error;
      if (typeof error === "object" && error !== null && "code" in error && error.code === -32601) {
        return { available: false, reason: WHISPER_CORE_UPGRADE_REQUIRED, engine: "whisper.cpp", models: [] };
      }
      return { available: false, reason: UNAVAILABLE, engine: "whisper.cpp", models: [] };
    }
  }
  async install(owner: object, input: unknown, onProgress?: (receivedBytes: number) => void): Promise<WhisperStatus> {
    const parsed = model.safeParse(input);
    if (!parsed.success) throw new Error(INVALID);
    // Watched regardless of onProgress: the idle deadline below rides on this
    // report stream even when no window is listening for a progress bar.
    let resetIdleTimeout: (() => void) | undefined;
    const stopWatching = this.startInstallWatch(receivedBytes => {
      try { onProgress?.(receivedBytes); } finally { resetIdleTimeout?.(); }
    });
    // The watch ends with the operation: on success or failure, and at once when
    // the window goes away or the install times out, even while the connection
    // is still closing.
    try {
      return parseStatus(await this.run(owner, "install", { model: parsed.data }, undefined, stopWatching,
        reset => { resetIdleTimeout = reset; }), this.context);
    }
    catch (error) { throw publicError(error, this.context); }
    finally { stopWatching?.(); }
  }
  async transcribe(owner: object, input: unknown): Promise<WhisperTranscription> {
    const parsed = parseWhisperRequest(input);
    try { return transcription.parse(await this.run(owner, "transcribe", {
      audio: { data: parsed.data, mimeType: "audio/wav" }, model: parsed.model, language: parsed.language,
      ...(parsed.task === undefined ? {} : { task: parsed.task }),
      ...(parsed.compute === undefined ? {} : { compute: parsed.compute }),
      ...(parsed.prompt === undefined ? {} : { prompt: parsed.prompt }),
    }, parsed.requestId)); }
    catch (error) { throw publicError(error, this.context); }
  }
  cancel(owner: object, input: unknown): { cancelled: boolean } {
    const parsed = requestId.safeParse(input);
    if (!parsed.success) throw new Error(INVALID);
    const operation = this.owners.get(owner)?.get("transcribe");
    if (!operation || operation.requestId !== parsed.data || operation.stopped) return { cancelled: false };
    operation.abort();
    return { cancelled: true };
  }
  releaseOwner(owner: object): void {
    const operations = this.owners.get(owner);
    if (!operations) return;
    for (const operation of operations.values()) operation.abort();
    this.owners.delete(owner);
  }
  close(): void {
    this.closed = true;
    for (const owner of this.owners.keys()) this.releaseOwner(owner);
  }
  /** Progress is a courtesy: a watcher that cannot start or report never fails the install. */
  private startInstallWatch(onProgress: (receivedBytes: number) => void): (() => void) | undefined {
    let stopped = false;
    let stop: (() => void) | undefined;
    try {
      stop = this.context.watchInstall?.(receivedBytes => {
        if (stopped || !isWhisperByteCount(receivedBytes)) return;
        try { onProgress(receivedBytes); } catch { /* the window went away */ }
      });
    } catch { return undefined; }
    return () => {
      if (stopped) return;
      stopped = true;
      try { stop?.(); } catch { /* already stopped */ }
    };
  }
  /**
   * `onStop` runs once the operation stops for any reason, before its connection has
   * finished closing. `onProgressReset` (install only) is handed a function, synchronously
   * and before any await, that turns the fixed deadline below into a rolling idle deadline;
   * `install()` calls it on every progress report.
   */
  private async run(owner: object, lane: Lane, params: JsonObject, id?: string, onStop?: () => void, onProgressReset?: (reset: () => void) => void): Promise<unknown> {
    if (this.closed) throw new Error(UNAVAILABLE);
    if (this.context.engineError?.()) throw new Error("WHISPER_ENGINE_UNAVAILABLE");
    let operations = this.owners.get(owner);
    if (operations?.has(lane) || this.inflight.size >= 8) throw new Error("WHISPER_BUSY: Wait for the current local Whisper operation to finish.");
    if (!operations) { operations = new Map(); this.owners.set(owner, operations); }
    let rejectAbort!: (reason: Error) => void;
    const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
    const operation: Operation = { lane, requestId: id, stopped: false, abort: () => {
      if (operation.stopped) return;
      operation.stopped = true;
      onStop?.();
      rejectAbort(new Error(CANCELLED));
      // SDK requests don't expose their JSON-RPC ID. Closing this dedicated
      // connection is Core's connection-owned cancellation signal.
      void operation.client?.close().catch(() => {});
    } };
    operations.set(lane, operation);
    this.inflight.add(operation);
    const timeoutMessage = lane === "install" ? INSTALL_TIMEOUT : "WHISPER_TIMEOUT: Local Whisper took too long. Try a shorter recording.";
    const expire = () => {
      if (operation.stopped) return;
      operation.stopped = true;
      onStop?.();
      rejectAbort(new Error(timeoutMessage));
      void operation.client?.close().catch(() => {});
    };
    // status/transcribe: one fixed deadline, exactly as before. install: the same
    // fixed deadline until the first progress report, then `onProgressReset` below
    // rearms it as a 120s idle deadline; `ceiling` bounds the whole operation
    // regardless of how often progress resets the idle deadline.
    let deadline = setTimeout(expire, TIMEOUTS[lane]);
    const ceiling = lane === "install" ? setTimeout(expire, INSTALL_CEILING_TIMEOUT) : undefined;
    if (lane === "install") onProgressReset?.(() => {
      if (operation.stopped) return;
      clearTimeout(deadline);
      deadline = setTimeout(expire, INSTALL_IDLE_TIMEOUT);
    });
    const work = (async () => {
      // The connection's own request timeout must not cut a progressing install
      // short at the old fixed deadline; `ceiling` is the real outer bound and
      // fires first regardless, since it was armed before this connects.
      // The transport never times out the install RPC itself (see socket.ts);
      // this lane's own deadlines above close the connection instead. The
      // connection's timeout still bounds the initialize handshake.
      const client = await this.connect(TIMEOUTS[lane]);
      operation.client = client;
      if (operation.stopped) { await client.close().catch(() => {}); throw new Error(CANCELLED); }
      return client.request(`audio.whisper.${lane}`, params);
    })();
    // Cancelled connection attempts retain their global permit until their
    // eventual settlement, so repeated cancel/connect cannot evade the cap.
    void work.finally(() => this.inflight.delete(operation)).catch(() => {});
    try {
      const result = await Promise.race([work, aborted]);
      if (operation.stopped) throw new Error(CANCELLED);
      return result;
    } finally {
      clearTimeout(deadline);
      if (ceiling !== undefined) clearTimeout(ceiling);
      operation.stopped = true;
      onStop?.();
      // Close also when validation, RPC or timeout fails. No automatic retries.
      await operation.client?.close().catch(() => {});
      if (operations.get(lane) === operation) operations.delete(lane);
      if (this.owners.get(owner) === operations && operations.size === 0) this.owners.delete(owner);
    }
  }
}
