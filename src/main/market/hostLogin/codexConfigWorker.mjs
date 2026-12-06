import { parentPort, workerData } from "node:worker_threads";
import { readStoreMode } from "./codexConfig.mjs";

// Reopen nonblocking and check this descriptor too. The path could now name a pipe.
try {
  parentPort.postMessage(readStoreMode(workerData, 32 * 1024 * 1024));
} catch {
  // TOML parser errors can quote the config. Only the store or a retry leaves this worker.
  parentPort.postMessage(null);
}
