/**
 * Plain names for the tools an agent calls. Core names a tool by its id
 * (exec_command, apply_patch, mcp.github.create_issue), and an id is not a
 * word a person reads on a card. This is the one table the cards read: the
 * approval card's chip, the title of a sub-agent's or a Goal step's request,
 * the effect review card and the approval notification all name a tool here.
 *
 * Only exact ids match. A card is where the user decides, so a tool whose
 * name merely contains "read" or "edit" never borrows a safer label than it
 * has. An MCP server's tool keeps its own name, without the
 * "mcp.<server>." prefix; any other id the table does not know is spelled
 * out in words.
 */

interface ToolAction {
  /** The card's chip: "Run a command". */
  readonly label: string;
  /** The rest of a title: "Sub-agent Braindance wants to run a command". */
  readonly phrase: string;
  /** What the person denied, alone and before its target: "running a command", "running" npm test. */
  readonly denied: readonly [alone: string, before: string];
  /** Tool ids, lowercase. */
  readonly ids: readonly string[];
}

const ACTIONS: readonly ToolAction[] = [
  {
    label: "Run a command",
    phrase: "run a command",
    denied: ["running a command", "running"],
    ids: ["exec_command", "bash", "shell", "local_shell", "run_terminal", "write_stdin", "powershell", "system.bash"],
  },
  { label: "Read a file", phrase: "read a file", denied: ["reading a file", "reading"], ids: ["read", "fileread", "read_file", "system.readfile"] },
  { label: "List a folder", phrase: "list a folder", denied: ["listing a folder", "listing"], ids: ["ls", "list_dir", "list_directory", "system.listdir"] },
  { label: "Write a file", phrase: "change a file", denied: ["writing a file", "writing"], ids: ["write", "filewrite", "write_file", "create_file"] },
  {
    label: "Edit a file",
    phrase: "change a file",
    denied: ["editing a file", "editing"],
    ids: ["edit", "fileedit", "multiedit", "notebookedit", "apply_patch", "str_replace_based_edit_tool", "str_replace_editor", "edit_file"],
  },
  {
    label: "Search files",
    phrase: "search files",
    denied: ["searching files", "searching files for"],
    ids: ["grep", "glob", "system.grep", "system.glob", "system.findfiles", "find_files", "search_files", "grep_files", "file_search"],
  },
  { label: "Fetch a web page", phrase: "fetch a web page", denied: ["fetching a web page", "fetching"], ids: ["webfetch", "web_fetch", "fetch_url"] },
  { label: "Search the web", phrase: "search the web", denied: ["searching the web", "searching the web for"], ids: ["websearch", "web_search", "search_query"] },
  { label: "Delete a file", phrase: "delete a file", denied: ["deleting a file", "deleting"], ids: ["system.delete"] },
  { label: "Move a file", phrase: "move a file", denied: ["moving a file", "moving"], ids: ["system.move"] },
  { label: "Create a folder", phrase: "create a folder", denied: ["creating a folder", "creating"], ids: ["system.mkdir"] },
];

const BY_ID: ReadonlyMap<string, ToolAction> = new Map(
  ACTIONS.flatMap((action) => action.ids.map((id) => [id, action] as const)),
);

/** Some providers put Core's own tools under a "functions." namespace. */
function actionFor(toolName: string): ToolAction | undefined {
  return BY_ID.get(toolName.trim().toLowerCase().replace(/^functions\./, ""));
}

/** An MCP server's tool, as the server names it: "mcp.github.create_issue" is "create_issue". */
export function mcpToolName(toolName: string): string | null {
  return /^mcp\.[^.]+\.(.+)$/u.exec(toolName.trim())?.[1] ?? null;
}

/** "system.gitWorktreeStatus" reads "Git worktree status". */
function spelledOut(toolName: string): string {
  const words = toolName
    .trim()
    .replace(/^(functions|system)\./i, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s._-]+/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());
  const phrase = words.join(" ");
  return phrase.length === 0 ? "a tool" : `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}`;
}

/** What a card calls a tool: "Run a command", "create_issue", "Git worktree status". */
export function toolDisplayName(toolName: string): string {
  const action = actionFor(toolName);
  if (action !== undefined) return action.label;
  return mcpToolName(toolName) ?? spelledOut(toolName);
}

/**
 * What a call does, in words only: the cards' name for it, else the tool's
 * own name spelled out ("mcp.agenc_market.market_hire" is "Market hire").
 */
export function toolActionWords(toolName: string): string {
  const action = actionFor(toolName);
  if (action !== undefined) return action.label;
  return spelledOut(mcpToolName(toolName) ?? toolName);
}

/** The end of a request's title: "wants to run a command", "wants to use create_issue". */
export function toolRequestPhrase(toolName: string | undefined): string {
  if (toolName === undefined || toolName.trim().length === 0) return "use a tool";
  const action = actionFor(toolName);
  if (action !== undefined) return action.phrase;
  const mcp = mcpToolName(toolName);
  if (mcp !== null) return `use ${mcp}`;
  const words = spelledOut(toolName);
  return `use ${words.charAt(0).toLowerCase()}${words.slice(1)}`;
}

/**
 * What a line says the person denied, after "You denied": "running npm test",
 * "editing a file", "using create_issue". The target is the call's command,
 * file, address or search, as the caller words it.
 */
export function toolDeniedPhrase(toolName: string, target?: string): string {
  const action = actionFor(toolName);
  if (action !== undefined) return target === undefined ? action.denied[0] : `${action.denied[1]} ${target}`;
  // An MCP tool by its own name in words ("market_hire" reads "market hire"), never its id.
  const words = spelledOut(mcpToolName(toolName) ?? toolName);
  const name = `${words.charAt(0).toLowerCase()}${words.slice(1)}`;
  return target === undefined ? `using ${name}` : `using ${name}: ${target}`;
}

/**
 * Core's own reason when it has nothing more to say than which tool asked:
 * "Permission required to use exec_command". The card's heading already
 * says so and its chip names the tool.
 */
export function isDefaultPermissionReason(reason: string, toolName: string | undefined): boolean {
  if (toolName === undefined) return false;
  return reason.trim().replace(/\.$/, "") === `Permission required to use ${toolName.trim()}`;
}

/**
 * A reason that names the tool by its id names it the way the card does.
 * Only a code-like id (exec_command, mcp.github.create_issue) is replaced,
 * and only as a whole token: "Read" is also an English word.
 */
export function withPlainToolName(text: string, toolName: string | undefined): string {
  const id = toolName?.trim() ?? "";
  if (!/[._]/.test(id)) return text;
  const name = toolDisplayName(id);
  if (name === id) return text;
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`(?<![\\w.])${escaped}(?![\\w.])`, "g"), name);
}
