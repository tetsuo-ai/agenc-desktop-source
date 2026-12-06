const UPDATE_RESERVED_MESSAGE = "AgenC is preparing an update. Try again after restart.";

/**
 * Closes the gap between accepting new work and that work appearing in Core's
 * active-turn snapshot (for example, while prompt attachments are loading).
 * The installer reserves this gate before its final active-work check.
 */
export class UpdateWorkGate {
  #reserved = false;
  #pending = 0;

  get reserved(): boolean { return this.#reserved; }
  get pending(): number { return this.#pending; }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#reserved) throw new Error(UPDATE_RESERVED_MESSAGE);
    // Both admission and accounting happen before invoking user work or
    // yielding, so an install cannot slip past an async preparation step.
    this.#pending += 1;
    try {
      return await operation();
    } finally {
      this.#pending -= 1;
    }
  }

  reserve(): void {
    if (this.#reserved) throw new Error(UPDATE_RESERVED_MESSAGE);
    if (this.#pending > 0) {
      throw new Error("AgenC has pending work. Wait for it to finish before installing the update.");
    }
    this.#reserved = true;
  }

  /** Failed installation/recovery reopens admission without changing work. */
  release(): void { this.#reserved = false; }
}
