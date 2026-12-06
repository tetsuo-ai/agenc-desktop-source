/**
 * The line shown when trusting a folder trusted the project around it. Core
 * keys trust by project root, so trusting ~/repo/packages/web trusts ~/repo,
 * with its project config, hooks and MCP servers.
 */
export function projectTrustNotice(
  projectRoot: string,
  homeDir?: string | null,
): string {
  return `This folder is part of the project at ${homeRelative(projectRoot, homeDir)}. Trusting it trusts that project.`;
}

function homeRelative(path: string, homeDir?: string | null): string {
  const home = homeDir?.replace(/[\\/]+$/, "") ?? "";
  if (home.length === 0) return path;
  if (path === home) return "~";
  for (const separator of ["/", "\\"]) {
    if (path.startsWith(`${home}${separator}`)) return `~${path.slice(home.length)}`;
  }
  return path;
}
