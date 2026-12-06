import { marketToolOf } from "./marketStepWords.js";

/** Human activity copy for a tool. Internal tool names never reach the UI. */
export function activityVerb(toolName: string): string {
  // A Market tool is one used, never a file read ("market_open_tasks" once counted as "read 1 file", rt11-b).
  if (marketToolOf(toolName) !== null) return "working";
  const name = toolName
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  const matches = (pattern: RegExp): boolean => pattern.test(name);
  if (matches(/(^|_)(transcrib\w*|speech_to_text)(_|$)/)) {
    return "transcribing audio";
  }
  if (
    matches(
      /(^|_)(imagine\w*|image_gen\w*|generate_image|generate_video)(_|$)/,
    )
  ) {
    return "creating media";
  }
  if (matches(/(^|_)(request_user_input|ask_user)(_|$)/)) {
    return "waiting for input";
  }
  if (matches(/(^|_)(wait|wait_agent|poll)(_|$)/)) {
    return "waiting for results";
  }
  if (matches(/(^|_)(run_agenc|spawn_agent|delegate|swarm|agent)(_|$)/)) {
    return "coordinating agents";
  }
  if (matches(/(^|_)(browser\w*|navigate|click|screenshot|page)(_|$)/)) {
    return "browsing";
  }
  if (matches(/(^|_)(web_search|search\w*|grep|glob|find)(_|$)/)) {
    return "searching";
  }
  if (matches(/(^|_)(fetch\w*|download|http)(_|$)/)) {
    return "fetching sources";
  }
  if (matches(/(^|_)(read\w*|open|view\w*|list\w*)(_|$)/)) {
    return "reading context";
  }
  if (matches(/(^|_)(apply_patch|edit\w*|patch)(_|$)/)) {
    return "editing files";
  }
  if (matches(/(^|_)(write\w*|create\w*|save)(_|$)/)) {
    return "writing files";
  }
  if (matches(/(^|_)(bash|shell|exec\w*|command|terminal|run)(_|$)/)) {
    return "running commands";
  }
  if (matches(/(^|_)(todo\w*|plan\w*)(_|$)/)) return "planning";
  return "working";
}

/** Actions counted by what they did: a failed or denied one did not (a failed command still ran). */
export const RESULT_VERBS: ReadonlySet<string> = new Set([
  "reading context", "editing files", "writing files", "fetching sources", "creating media", "transcribing audio",
]);

/**
 * A call whose action is counted by what it did, which its turn ended without
 * an answer for: it was waiting on its card or running when the turn was cut
 * short (`state` done, `settled` unset). It did not do what its verb says.
 */
export function unansweredResult(
  item: { readonly state: string; readonly settled?: boolean; readonly toolName: string },
  verb = activityVerb(item.toolName),
): boolean {
  return item.state === "done" && item.settled !== true && RESULT_VERBS.has(verb);
}


export const isToolDiscovery = (name: string): boolean => /(?:^|[._])(?:search_?tools|tool_?search)$/i.test(name);
