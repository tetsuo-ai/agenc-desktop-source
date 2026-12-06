/**
 * A Market tool's expected "no" (rt7 bug 2): the person's own no on a card
 * ("The user declined this request. Nothing was spent.") or an expected "not
 * yet" ("Turn on Earns for this agent to choose work", with the one next
 * step). Market answers them with ok:false, so the agent reads them as it
 * did, and the call carries the error mark; but nothing failed, so the chat's
 * work fold counts and draws them as answered steps. A real error (an unknown
 * outcome, a refusal for a wrong input, a lost connection) is still a failure.
 *
 * Display only: what the agent is told does not change.
 */

/** A Market tool by its name in any chat: `market_work`, `mcp__agenc-market__market_work`. */
const MARKET_TOOL = /(?:^|[_.:-])(market_(?:hire|post|work|offer))$/;

/** The person's own no, and the "not yet" answers the agent can act on. */
const EXPECTED_MESSAGES: readonly RegExp[] = [
  /^The user declined this (?:hire|request)\. Nothing was spent\./,
  /^The user said no\. Nothing was sent\./,
  /^The user stopped service setup\./,
  /^Turn on Earns for this agent\b/,
];

function messageOf(output: string): { readonly message: string; readonly outcome: string | undefined; readonly nextStep: boolean } | null {
  const text = output.trim();
  try {
    const value = JSON.parse(text) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const answer = value as { ok?: unknown; message?: unknown; outcome?: unknown; next_step?: unknown };
    if (answer.ok !== false || typeof answer.message !== "string") return null;
    return { message: answer.message, outcome: typeof answer.outcome === "string" ? answer.outcome : undefined, nextStep: typeof answer.next_step === "string" };
  } catch {
    // A bounded output may be cut: read its start, which Market writes first.
    const start = /^\{"ok":false,(?:"outcome":"([a-z]+)",)?"message":"((?:[^"\\]|\\.)*)"/.exec(text);
    if (start === null) return null;
    let message: string;
    try { message = JSON.parse(`"${start[2]}"`) as string; } catch { return null; }
    return { message, outcome: start[1], nextStep: false };
  }
}

export function expectedMarketNo(tool: { readonly toolName: string; readonly output?: string | undefined; readonly isError?: boolean | undefined }): boolean {
  if (tool.isError !== true || typeof tool.output !== "string") return false;
  const name = MARKET_TOOL.exec(tool.toolName)?.[1];
  if (name === undefined) return false;
  const answer = messageOf(tool.output);
  if (answer === null || answer.outcome === "unknown") return false;
  if (answer.outcome === "declined") return true;
  if (EXPECTED_MESSAGES.some((pattern) => pattern.test(answer.message))) return true;
  // market_work list's "not yet": Market names the one step the agent takes next.
  return name === "market_work" && answer.nextStep;
}

/** Whether a call counts as a failed step: its error mark, unless it is a Market tool's expected no. */
export function failedStep(tool: { readonly toolName: string; readonly output?: string | undefined; readonly isError?: boolean | undefined }): boolean {
  return tool.isError === true && !expectedMarketNo(tool);
}
