import { parseApplyPatch } from "../DiffView.js";
import type { ChangesPart } from "./types.js";

/** Older outside turns recorded the step only on each diff section. */
export function stepsByFile(part: ChangesPart): ReadonlyMap<string, readonly string[]> {
  const steps = new Map<string, readonly string[]>();
  if (part.sectionSteps?.length && part.diff && part.files.some(file => file.stepIds === undefined)) {
    for (const [index, section] of (parseApplyPatch(part.diff) ?? []).entries()) {
      const id = part.sectionSteps[index];
      const path = section.movedTo ?? section.path;
      const ids = steps.get(path) ?? [];
      if (id !== undefined && !ids.includes(id)) steps.set(path, [...ids, id]);
    }
  }
  for (const file of part.files) {
    if (file.stepIds !== undefined) steps.set(file.path, file.stepIds);
  }
  return steps;
}

/** Read the whole file change, or just the sections attributed to the selected call. */
export function changedFilePatch(
  part: Pick<ChangesPart, "diff" | "sectionSteps">, file: ChangesPart["files"][number], stepId?: string,
): string | undefined {
  if (file.linesUnknown) return undefined;
  const sections = part.sectionSteps;
  if (stepId !== undefined && !sections && (file.stepIds?.length ?? 0) > 1) return undefined;
  return filePatch(part, file.path, (index, path) =>
    path === file.path && (stepId === undefined || !sections || sections[index] === stepId));
}

function diffPath(header: string): string {
  const path = header.split("\t")[0];
  // Git quotes paths with whitespace or non-ASCII bytes. JSON handles the
  // common quoted form; unsupported escapes stay unmatched, never guessed.
  let decoded = path;
  if (path.startsWith('"')) {
    try { decoded = JSON.parse(path) as string; } catch { return path; }
  }
  return decoded.replace(/^[ab]\//, "");
}

/** Adapt one file of a unified diff to the existing stacked DiffView. */
export function filePatch(part: Pick<ChangesPart, "diff">, path: string, includeSection?: (index: number, path: string) => boolean): string | undefined {
  if (!part.diff) return undefined;
  const existing = parseApplyPatch(part.diff);
  if (existing) {
    const files = existing.filter((section, index) => (section.path === path || section.movedTo === path)
      && (!includeSection || includeSection(index, section.movedTo ?? section.path)));
    if (!files.length) return undefined;
    return ["*** Begin Patch", ...files.flatMap(file => {
      const op = { add: "Add", update: "Update", delete: "Delete" }[file.op];
      return [`*** ${op} File: ${file.path}`, ...(file.movedTo ? [`*** Move to: ${file.movedTo}`] : []),
        ...file.lines.map(line => `${{ add: "+", del: "-", ctx: " ", meta: "" }[line.kind]}${line.text}`)];
    }), "*** End Patch"].join("\n");
  }
  const lines = part.diff.split(/\r?\n/);
  let oldLeft = 0;
  let newLeft = 0;
  let selected = false;
  let found = false;
  let operation = "Update";
  let sourcePath = path;
  let sectionIndex = 0;
  const body: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (oldLeft === 0 && newLeft === 0 && line.startsWith("--- ") && lines[i + 1]?.startsWith("+++ ")) {
      const before = diffPath(line.slice(4));
      const after = diffPath(lines[++i].slice(4));
      const target = after === "/dev/null" ? before : after;
      selected = target === path && (!includeSection || includeSection(sectionIndex, target));
      sectionIndex++;
      if (selected) {
        found = true;
        sourcePath = before === "/dev/null" ? path : before;
        operation = before === "/dev/null" ? "Add" : after === "/dev/null" ? "Delete" : "Update";
      }
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      if (selected) body.push(line);
      continue;
    }
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith(" ")) { oldLeft--; newLeft--; }
      else if (line.startsWith("-")) oldLeft--;
      else if (line.startsWith("+")) newLeft--;
      else continue;
      if (selected) body.push(line);
    }
  }
  return found ? ["*** Begin Patch", `*** ${operation} File: ${sourcePath}`, ...(sourcePath !== path ? [`*** Move to: ${path}`] : []), ...body, "*** End Patch"].join("\n") : undefined;
}
