import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { HARNESSES, type HarnessSpec } from "./harnesses.js";
import { isCustomAgentId } from "../../shared/outsideAgents.js";
import { OUTSIDE_AGENT_SCOPE_PREFIX } from "../../shared/market.js";

interface Entry { name: string; command: string }

/** Split a local command into argv. Quotes group arguments. Nothing is expanded or evaluated. */
function commandArgs(command: string): string[] {
  if (command.length > 2048 || /[\x00-\x1f]/u.test(command)) throw new Error("Invalid command.");
  const args: string[] = [];
  let word = "", quote = "", started = false, escape = false;
  for (const ch of command.trim()) {
    if (escape) { word += ch; escape = false; }
    else if (ch === "\\" && quote !== "'") { escape = true; }
    else if (quote) { if (ch === quote) quote = ""; else word += ch; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/u.test(ch)) { if (started) args.push(word); word = ""; started = false; continue; }
    else word += ch;
    started = true;
  }
  if (quote || escape) throw new Error("Unfinished command.");
  if (started) args.push(word);
  const binary = args[0];
  if (!binary || (!isAbsolute(binary) && !/^[\w.+-]+$/.test(binary))) throw new Error("Use an executable name or full path.");
  return args;
}

function specFor(entry: Entry): HarnessSpec {
  const id = `acp:${entry.name}` as const;
  if (!isCustomAgentId(id)) throw new Error("Invalid agent name.");
  const [binary, ...acpArgs] = commandArgs(entry.command);
  return { id, label: entry.name, binary: binary!, acpArgs, ownHome: [], writes: "project", route: "acp",
    scope: OUTSIDE_AGENT_SCOPE_PREFIX + "acp-" + createHash("sha256").update(id).digest("hex").slice(0, 24) };
}

export class CustomAgents {
  readonly #entries: Entry[] = [];
  #readError = false;
  constructor(private readonly path: string) {
    try {
      const entries: unknown = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(entries)) throw new Error("Invalid agent list.");
      for (const entry of entries) this.#add(entry, false);
    } catch (error) {
      this.#readError = (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  register(entry: Entry): void {
    if (this.#readError) throw new Error("Could not read saved agents.");
    this.#add(entry, true);
  }

  #add(entry: Entry, save: boolean): void {
    const spec = specFor(entry);
    if (spec.label.toLowerCase() === "agenc" || Object.values(HARNESSES).some(other => other.label.toLowerCase() === spec.label.toLowerCase())) {
      throw new Error("Agent name already in use.");
    }
    if (save) {
      writeFileSync(this.path + ".tmp", JSON.stringify([...this.#entries, entry]), { mode: 0o600 });
      renameSync(this.path + ".tmp", this.path);
    }
    this.#entries.push(entry);
    HARNESSES[spec.id] = spec;
  }
}
