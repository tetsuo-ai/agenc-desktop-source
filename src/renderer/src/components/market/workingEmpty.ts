import { windowsMarket } from "../../market.js";
import type { AgentView } from "../../../../vendor/agenc-wallet/types.js";

/**
 * What Jobs > Working on says with no jobs yet (rt6 tester A bug 6: "Nothing
 * yet. Switch on Earns..." while Earns was on and a hire waited). With Earns
 * on it names the agents that look for jobs, and says why a hire waits when
 * the wallet says it (`earn.needsMoney`).
 */
export function workingEmptyWords(agents: readonly Pick<AgentView, "name" | "earn">[]): string {
  if (windowsMarket()) return "No paid jobs to show.";
  const earning = agents.filter((agent) => agent.earn?.enabled === true);
  if (earning.length === 0) return "Nothing yet. Switch on Earns for an agent on Home, and the jobs it does show up here.";
  const waiting = earning.map((agent) => agent.earn.needsMoney?.text).find((text): text is string => typeof text === "string" && text.length > 0);
  if (waiting !== undefined) return `Nothing taken yet. ${waiting}`;
  const names = earning.map((agent) => agent.name);
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]!}`;
  return `Nothing taken yet. Earns is on for ${who}: a job ${names.length === 1 ? "it takes" : "they take"} shows up here.`;
}
