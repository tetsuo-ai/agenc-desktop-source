import type { GitChangeKind, GitChangedFile } from "./gitPanel";

/** A plain default commit message from the files picked. */
export function defaultCommitMessage(files: readonly Pick<GitChangedFile, "path" | "kind">[]): string {
  if (files.length === 0) return "";
  const name = (file: string) => file.split("/").pop() ?? file;
  const verb = (kind: GitChangeKind) => kind === "added" || kind === "untracked" ? "Add"
    : kind === "deleted" ? "Remove" : kind === "renamed" ? "Rename" : "Update";
  const verbs = new Set(files.map((file) => verb(file.kind)));
  const lead = verbs.size === 1 ? [...verbs][0] : "Update";
  if (files.length === 1) return `${lead} ${name(files[0].path)}`;
  if (files.length === 2) return `${lead} ${name(files[0].path)} and ${name(files[1].path)}`;
  const folders = new Set(files.map((file) => file.path.includes("/") ? file.path.slice(0, file.path.lastIndexOf("/")) : ""));
  if (folders.size === 1 && [...folders][0] !== "") return `${lead} ${files.length} files in ${[...folders][0]}`;
  return `${lead} ${name(files[0].path)} and ${files.length - 1} other files`;
}
