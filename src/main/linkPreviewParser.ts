import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

export interface ParsedPageMetadata {
  meta: Record<string, string>;
  titleText: string;
  faviconHref?: string;
}

type ParserKind = "headClosed" | "parse";
type Job = { kind: ParserKind; html: string; resolve: (value: never) => void };
const DEADLINE_MS = 250;
const MAX_QUEUE = 64;

// electron-vite emits the second main entry beside index.js. Vitest runs the
// source ESM worker directly so tests do not depend on an earlier build.
const workerPath = process.env.VITEST
  ? fileURLToPath(new URL("./linkPreviewWorker.mjs", import.meta.url))
  : join(__dirname, "linkPreviewWorker.js");

class ParserWorker {
  private worker: Worker | undefined;
  private active: Job | undefined;
  private queue: Job[] = [];
  private nextId = 0;

  run(kind: "headClosed", html: string): Promise<boolean | null>;
  run(kind: "parse", html: string): Promise<ParsedPageMetadata | null>;
  run(kind: ParserKind, html: string): Promise<boolean | ParsedPageMetadata | null> {
    if (this.queue.length >= MAX_QUEUE) return Promise.resolve(null);
    return new Promise(resolve => {
      this.queue.push({ kind, html, resolve: resolve as (value: never) => void });
      this.dispatch();
    });
  }

  private discard(): void {
    const worker = this.worker;
    this.worker = undefined;
    if (worker) void worker.terminate().catch(() => undefined);
  }

  private dispatch(): void {
    if (this.active || !this.queue.length) return;
    const job = this.queue.shift()!;
    this.active = job;
    try {
      if (!this.worker) {
        this.worker = new Worker(workerPath, {
          resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
        });
        this.worker.unref();
      }
      const worker = this.worker;
      const id = ++this.nextId;
      let done = false;
      const finish = (value: boolean | ParsedPageMetadata | null, failed: boolean): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.off("message", onMessage);
        worker.off("error", onFailure);
        worker.off("exit", onFailure);
        if (failed) this.discard();
        this.active = undefined;
        job.resolve(value as never);
        this.dispatch();
      };
      const onMessage = (message: { id: number; value?: boolean | ParsedPageMetadata; error?: boolean }): void => {
        if (message.id === id) finish(message.error ? null : message.value ?? null, !!message.error);
      };
      const onFailure = (): void => finish(null, true);
      const timer = setTimeout(onFailure, DEADLINE_MS);
      worker.on("message", onMessage);
      worker.on("error", onFailure);
      worker.on("exit", onFailure);
      worker.postMessage({ id, kind: job.kind, html: job.html });
    } catch {
      this.discard();
      this.active = undefined;
      job.resolve(null as never);
      this.dispatch();
    }
  }
}

const parser = new ParserWorker();
export const parseMetadata = (html: string): Promise<ParsedPageMetadata | null> => parser.run("parse", html);
export const hasExplicitHeadClose = (html: string): Promise<boolean | null> => parser.run("headClosed", html);
