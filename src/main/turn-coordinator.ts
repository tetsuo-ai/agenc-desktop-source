import type {
  CancelTurnRequest,
  CancelTurnResult,
  PromptAdmission,
  PromptRequest,
} from "../shared/types.js";

export interface RegisteredTurn {
  readonly sessionId: string;
  readonly operationId: string;
  readonly clientMessageId: string;
}

export interface TurnAdmission<T extends RegisteredTurn> {
  readonly admission: PromptAdmission;
  readonly turn?: T;
}

export function shouldDispatchReservedTurn(turn: {
  readonly cancelRequested: boolean;
}): boolean {
  return !turn.cancelRequested;
}

export function cancellationResultIsStale(
  expectedTurnId: string,
  result: {
    readonly cancelled?: unknown;
    readonly stale?: unknown;
    readonly activeTurnId?: unknown;
  },
): boolean {
  return (
    result.stale === true ||
    result.cancelled === false ||
    (typeof result.activeTurnId === "string" &&
      result.activeTurnId !== expectedTurnId)
  );
}

export type ReservedTurnSetup<TClient, TSession> =
  | {
      readonly ready: true;
      readonly client: TClient;
      readonly session: TSession;
    }
  | { readonly ready: false; readonly reason: "released" | "cancelled" };

/** Setup barrier used before the first daemon message can be dispatched. */
export async function prepareReservedTurn<TClient, TSession>(
  turn: { readonly cancelRequested: boolean },
  options: {
    readonly connect: () => Promise<TClient>;
    readonly isOwner: () => boolean;
    readonly currentSession: () => TSession | undefined;
    readonly resume: (client: TClient) => Promise<TSession>;
    readonly saveSession: (session: TSession) => void;
  },
): Promise<ReservedTurnSetup<TClient, TSession>> {
  const client = await options.connect();
  if (!options.isOwner()) return { ready: false, reason: "released" };
  if (turn.cancelRequested) return { ready: false, reason: "cancelled" };

  let session = options.currentSession();
  if (session === undefined) {
    session = await options.resume(client);
    if (!options.isOwner()) return { ready: false, reason: "released" };
    options.saveSession(session);
  }
  if (turn.cancelRequested) return { ready: false, reason: "cancelled" };
  return { ready: true, client, session };
}

function invalidPromptMessage(request: PromptRequest): string | null {
  if (typeof request.sessionId !== "string" || request.sessionId.trim().length === 0) {
    return "Session ID is required";
  }
  if (typeof request.content !== "string" || request.content.trim().length === 0) {
    return "Prompt content is required";
  }
  if (
    typeof request.operationId !== "string" ||
    request.operationId.trim().length === 0
  ) {
    return "Operation ID is required";
  }
  if (
    typeof request.clientMessageId !== "string" ||
    request.clientMessageId.trim().length === 0
  ) {
    return "Client message ID is required";
  }
  return null;
}

/**
 * Synchronous, per-session turn ownership. Keeping this independent of
 * Electron and the SDK makes same-tick admission and stale cleanup directly
 * testable without launching the app or daemon.
 */
export class TurnAdmissionRegistry<T extends RegisteredTurn> {
  readonly #activeBySession = new Map<string, T>();

  admit(
    request: PromptRequest,
    options: {
      readonly daemonConnected: boolean;
      readonly acceptedAt: string;
      readonly create: () => T;
    },
  ): TurnAdmission<T> {
    const operationId =
      typeof request.operationId === "string" ? request.operationId : "";
    const clientMessageId =
      typeof request.clientMessageId === "string"
        ? request.clientMessageId
        : "";
    const invalid = invalidPromptMessage(request);
    if (invalid !== null) {
      return {
        admission: {
          accepted: false,
          operationId,
          clientMessageId,
          code: "INVALID_REQUEST",
          message: invalid,
        },
      };
    }

    if (!options.daemonConnected) {
      return {
        admission: {
          accepted: false,
          operationId: request.operationId,
          clientMessageId: request.clientMessageId,
          code: "DAEMON_OFFLINE",
          message: "AgenC daemon is not connected",
        },
      };
    }

    const active = this.#activeBySession.get(request.sessionId);
    if (active !== undefined) {
      return {
        admission: {
          accepted: false,
          operationId: request.operationId,
          clientMessageId: request.clientMessageId,
          code: "TURN_IN_PROGRESS",
          message: "This session already has an active turn",
          activeOperationId: active.operationId,
        },
      };
    }

    const turn = options.create();
    this.#activeBySession.set(request.sessionId, turn);
    return {
      admission: {
        accepted: true,
        operationId: request.operationId,
        clientMessageId: request.clientMessageId,
        acceptedAt: options.acceptedAt,
      },
      turn,
    };
  }

  get(sessionId: string): T | undefined {
    return this.#activeBySession.get(sessionId);
  }

  values(): readonly T[] {
    return [...this.#activeBySession.values()];
  }

  classifyCancel(request: CancelTurnRequest):
    | { readonly result: CancelTurnResult; readonly turn?: T } {
    const active = this.#activeBySession.get(request.sessionId);
    if (active === undefined) {
      return {
        result: {
          accepted: false,
          sessionId: request.sessionId,
          operationId: request.operationId,
          code: "NO_ACTIVE_TURN",
          message: "This session has no active local turn",
        },
      };
    }
    if (active.operationId !== request.operationId) {
      return {
        result: {
          accepted: false,
          sessionId: request.sessionId,
          operationId: request.operationId,
          code: "STALE_OPERATION",
          message: "That turn is no longer active",
        },
      };
    }
    return {
      result: {
        accepted: true,
        sessionId: request.sessionId,
        operationId: request.operationId,
      },
      turn: active,
    };
  }

  /** Delete only when the exact reserved object still owns the session. */
  release(turn: T): boolean {
    if (this.#activeBySession.get(turn.sessionId) !== turn) return false;
    this.#activeBySession.delete(turn.sessionId);
    return true;
  }

  clear(): readonly T[] {
    const active = this.values();
    this.#activeBySession.clear();
    return active;
  }
}
