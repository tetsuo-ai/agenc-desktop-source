export const MAX_OUTSIDE_TEXT_BYTES = 256 * 1024;

export function isOutsideTextFile(path: string): boolean {
  const name = path.split(/[\\/]/).pop() ?? "";
  if (/^(?:readme|license|makefile|dockerfile|justfile)(?:\.|$)/i.test(name)) return true;
  return /\.(?:txt|md|markdown|csv|tsv|jsonl?|ya?ml|toml|xml|html?|css|[cm]?[jt]sx?|py|sh|rs|go|java|c|cpp|h|hpp|swift|rb|sql|log|diff|patch)$/i.test(path);
}
