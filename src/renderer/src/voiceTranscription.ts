/**
 * Per-path generations keep a completed older RPC from overwriting a newer
 * retry or a re-attached file that happens to use the same canonical path.
 */
export class VoiceTranscriptionGenerations {
  #generations = new Map<string, number>();
  #nextGeneration = 0;

  begin(path: string): number {
    const generation = ++this.#nextGeneration;
    this.#generations.set(path, generation);
    return generation;
  }

  invalidate(path: string): void {
    this.#generations.delete(path);
  }

  isCurrent(path: string, generation: number): boolean {
    return this.#generations.get(path) === generation;
  }
}
