/**
 * For tests: reads the two walls (confinement.ts) as the systems do, so a test can ask what a path is inside one on any
 * computer. bubblewrap mounts in the order of its arguments, and a later mount hides what lies below it; sandbox-exec
 * takes the last rule that matches. The runs in the real walls stay the proof that the systems do that.
 */

/** What a path is inside the wall: not there or closed, read only, or read and written. */
export type Access = "none" | "read" | "write";

const within = (path: string, folder: string): boolean => folder === "/" || path === folder || path.startsWith(`${folder}/`);

const TAKES: Readonly<Record<string, number>> = { "--bind": 2, "--bind-try": 2, "--ro-bind": 2, "--ro-bind-try": 2, "--dev-bind-try": 2,
  "--symlink": 2, "--tmpfs": 1, "--dev": 1, "--proc": 1, "--chdir": 1, "--unsetenv": 1 };

/** The Linux wall: what the last mount at or above `path` makes of the computer's own file there. */
export function linuxAccess(args: readonly string[], path: string): Access {
  let access: Access = "none";
  for (let at = 0; at < args.length && args[at] !== "--"; at += 1 + (TAKES[args[at]!] ?? 0)) {
    const option = args[at]!;
    if (/^--(?:ro-|dev-)?bind(?:-try)?$/.test(option)) {
      if (within(path, args[at + 2]!)) access = args[at + 1] !== args[at + 2] ? "none" : option.startsWith("--ro-") ? "read" : "write";
    } else if ((option === "--tmpfs" || option === "--dev" || option === "--proc") && within(path, args[at + 1]!)) access = "none";
  }
  return access;
}

type Term = string | { readonly text: string } | readonly Term[];

const read = new Map<string, Term[]>();

/** An SBPL profile as nested lists: symbols as strings, string and regular expression literals as `{ text }`. */
function parse(profile: string): Term[] {
  const known = read.get(profile);
  if (known !== undefined) return known;
  const tokens = profile.replace(/^\s*;.*$/gm, "").match(/#"(?:\\"|[^"])*"|"(?:\\.|[^"\\])*"|[()]|[^\s()"]+/g) ?? [];
  const list = (): Term[] => {
    const items: Term[] = [];
    for (;;) {
      const token = tokens.shift();
      if (token === undefined || token === ")") return items;
      if (token === "(") items.push(list());
      else if (token.startsWith('#"')) items.push({ text: token.slice(2, -1).replace(/\\"/g, '"') });
      else if (token.startsWith('"')) items.push({ text: token.slice(1, -1).replace(/\\(["\\])/g, "$1") });
      else items.push(token);
    }
  };
  const rules = list();
  read.set(profile, rules);
  return rules;
}

const covers = (rule: string, operation: string): boolean =>
  rule === "default" || rule === operation || (rule.endsWith("*") && operation.startsWith(rule.slice(0, -1)));

function matches(filter: Term, path: string, folder: boolean): boolean {
  if (typeof filter === "string" || !Array.isArray(filter)) return false;
  const [kind, value] = filter as readonly Term[];
  if (kind === "require-all") return filter.slice(1).every(part => matches(part, path, folder));
  if (kind === "require-any") return filter.slice(1).some(part => matches(part, path, folder));
  if (kind === "require-not") return !matches(filter[1]!, path, folder);
  if (kind === "vnode-type") return value === "DIRECTORY" && folder;
  const text = typeof value === "object" && !Array.isArray(value) ? (value as { readonly text: string }).text : "";
  if (kind === "subpath") return within(path, text);
  if (kind === "literal") return path === text;
  if (kind === "prefix") return path.startsWith(text);
  if (kind === "regex") return new RegExp(text).test(path);
  // (remote unix-socket (subpath ...)): a connection to a socket at that path.
  if (kind === "remote") return filter.length > 2 && matches(filter[2]!, path, folder);
  return false;
}

/** The macOS wall: whether `operation` on `path`, a file unless said otherwise, is allowed (the last rule that names both decides). */
export function macAllows(profile: string, operation: string, path: string, folder = false): boolean {
  let allowed = false;
  for (const read of parse(profile)) {
    // (if (defined? 'operation) rule): a rule for a macOS that knows the operation.
    const rule = Array.isArray(read) && read[0] === "if" ? read[2]! : read;
    if (!Array.isArray(rule) || (rule[0] !== "allow" && rule[0] !== "deny")) continue;
    const operations = rule.slice(1).filter((term): term is string => typeof term === "string");
    const filters = rule.slice(1).filter(term => typeof term !== "string");
    if (!operations.some(name => covers(name, operation))) continue;
    if (filters.length === 0 || filters.some(filter => matches(filter, path, folder))) allowed = rule[0] === "allow";
  }
  return allowed;
}

/** What a file is inside the macOS wall. A place that may be written but not read counts as "write" too. */
export function macAccess(profile: string, path: string): Access {
  return macAllows(profile, "file-write-data", path) ? "write" : macAllows(profile, "file-read-data", path) ? "read" : "none";
}
