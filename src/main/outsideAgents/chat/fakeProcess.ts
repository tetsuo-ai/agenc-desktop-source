/** A scripted CLI process for the adapter tests: answers what the adapter writes with recorded lines. */
import type { AgentProcess } from "./engine.js";

export class FakeProcess implements AgentProcess {
  readonly written: unknown[] = [];
  readonly signals: string[] = [];
  inputClosed = false;
  stderr = "";
  #lines: Array<(line: string) => void> = [];
  #exits: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = [];
  #exited = false;
  constructor(private readonly onWrite: (message: Record<string, unknown>, process: FakeProcess) => void = () => {}) {}

  write(line: string): void {
    const message = JSON.parse(line) as Record<string, unknown>;
    this.written.push(message);
    queueMicrotask(() => this.onWrite(message, this));
  }
  closeInput(): void { this.inputClosed = true; }
  onLine(listener: (line: string) => void): void { this.#lines.push(listener); }
  onExit(listener: (code: number | null, signal: NodeJS.Signals | null) => void): void { this.#exits.push(listener); }
  stderrTail(): string { return this.stderr; }
  kill(signal?: NodeJS.Signals): void {
    this.signals.push(signal ?? "SIGTERM");
    this.exit(null, signal ?? "SIGTERM");
  }
  emit(message: unknown): void {
    const line = typeof message === "string" ? message : JSON.stringify(message);
    for (const listener of this.#lines) listener(line);
  }
  exit(code: number | null, signal: NodeJS.Signals | null = null): void {
    if (this.#exited) return;
    this.#exited = true;
    for (const listener of this.#exits) listener(code, signal);
  }
}

export function readFixture(text: string): Record<string, unknown>[] {
  return text.split("\n").filter(line => line.trim().length > 0).map(line => JSON.parse(line) as Record<string, unknown>);
}
