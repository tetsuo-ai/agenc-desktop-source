/** Reconstruct the bytes a successful file tool described. When an engine only
 * reports a path (or a shell command), the person reviews that file instead. */
export type FileEdit = { path: string } & (
  { kind: "write"; content: string } | { kind: "remove" } |
  { kind: "replace"; before: string; after: string; all?: boolean } |
  { kind: "patch"; lines: string[] }
);

export function toolEdits(tool: string, input: unknown): FileEdit[] {
  const args = input && typeof input === "object" ? input as Record<string, unknown> : {};
  const file = args.file_path ?? args.path;
  if (/^(?:FileWrite|Write|write_file)$/i.test(tool) && typeof file === "string" && typeof args.content === "string") {
    return [{ path: file, kind: "write", content: args.content }];
  }
  if (/^(?:FileEdit|Edit|edit_file|replace)$/i.test(tool) && typeof file === "string") {
    const before = args.old_string ?? args.oldString ?? args.oldText;
    const after = args.new_string ?? args.newString ?? args.newText;
    if (typeof before === "string" && before && typeof after === "string") {
      return [{ path: file, kind: "replace", before, after, all: args.replace_all === true }];
    }
  }
  if (!/^(?:apply_patch|ApplyPatch)$/i.test(tool)) return [];
  const patch = typeof input === "string" ? input : args.input ?? args.patch;
  if (typeof patch !== "string" || patch.length > 2_000_000) return [];
  const lines = patch.trimEnd().split("\n");
  if (lines.shift() !== "*** Begin Patch" || lines.pop() !== "*** End Patch") return [];
  const edits: FileEdit[] = [];
  for (let i = 0; i < lines.length;) {
    const header = /^\*\*\* (Add|Delete|Update) File: (.+)$/.exec(lines[i++]!);
    if (!header) return [];
    const start = i;
    while (i < lines.length && (!lines[i]!.startsWith("*** ") || lines[i] === "*** End of File")) i++;
    const body = lines.slice(start, i);
    const path = header[2]!;
    if (header[1] === "Update") edits.push({ path, kind: "patch", lines: body });
    else if (header[1] === "Delete") edits.push({ path, kind: "remove" });
    else if (body.every(line => line.startsWith("+"))) edits.push({ path, kind: "write", content: body.map(line => line.slice(1) + "\n").join("") });
    else return [];
  }
  return edits;
}

/** Undefined means that the reported edit cannot explain a complete new file. */
export function editedText(previous: string | null, edit: FileEdit): string | null | undefined {
  if (edit.kind === "write") return edit.content;
  if (edit.kind === "remove") return null;
  if (previous === null) return undefined;
  if (edit.kind === "replace") {
    const index = previous.indexOf(edit.before);
    if (index < 0 || (!edit.all && previous.indexOf(edit.before, index + 1) >= 0)) return undefined;
    return edit.all ? previous.replaceAll(edit.before, () => edit.after)
      : previous.slice(0, index) + edit.after + previous.slice(index + edit.before.length);
  }
  // Match complete lines. A repeated context or a pure insertion without
  // context needs the person's review.
  let text = "\n" + previous + "\n";
  let cursor = 0;
  let old: string[] = [];
  let next: string[] = [];
  const flush = (): boolean => {
    if (!old.length && !next.length) return true;
    if (!old.length) return false;
    const needle = "\n" + old.join("\n") + "\n";
    const found = text.indexOf(needle, cursor);
    if (found < 0 || text.indexOf(needle, found + 1) >= 0) return false;
    const replacement = "\n" + next.map(line => line + "\n").join("");
    text = text.slice(0, found) + replacement + text.slice(found + needle.length);
    cursor = found + replacement.length - 1;
    old = [];
    next = [];
    return true;
  };
  for (const line of edit.lines) {
    if (line.startsWith("@@") || line === "*** End of File") { if (!flush()) return undefined; }
    else if (line.startsWith("-")) old.push(line.slice(1));
    else if (line.startsWith("+")) next.push(line.slice(1));
    else if (line.startsWith(" ")) { old.push(line.slice(1)); next.push(line.slice(1)); }
    else return undefined;
  }
  return flush() ? text.slice(1, -1) : undefined;
}
