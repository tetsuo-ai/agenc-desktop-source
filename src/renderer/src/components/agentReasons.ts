/**
 * The line under an unavailable agent's name in the Agent list is one line (product decision, 2026-11-29: "no more than one line of
 * text under the agent; two lines is ugly"). The full reason stays on hover and for screen readers; this gives the short
 * form that shows, with the important words first. Anything it does not know is cut to its first sentence, and the row's
 * style cuts that with an ellipsis.
 */
export const AGENT_REASON_MAX = 30;

const RULES: ReadonlyArray<readonly [RegExp, (match: RegExpExecArray) => string]> = [
  [/^Antigravity needs a Gemini API key/, () => "Needs a Gemini API key."],
  [/^Add (an? .+? key) in Settings > Providers\.$/, (m) => `Needs ${m[1]!.replace(/^an? /, "a ").replace(/ \(.*\)/, "")}.`],
  [/^Hermes has .+ switched off in config\.yaml\./, () => "Hermes has it switched off."],
  [/^Hermes sends its .+ key to another address set in config\.yaml\./, () => "Hermes uses its own endpoint."],
  [/^Desktop cannot read the provider settings in Hermes/, () => "Provider settings unreadable."],
  [/^Choose a provider with hermes model\./, () => "Choose a Hermes provider."],
  [/^Hermes Agent has no (.+?) key Desktop can use\./, (m) => `No ${m[1]!.replace(/ \(.*\)/, "")} key to use.`],
  [/^Hermes Agent cannot start/, () => "Cannot start here."],
  [/^Hermes Agent runs in Desktop on macOS/, () => "Runs on macOS only for now."],
  [/^Desktop runs Hermes Agent from its installer's folder/, () => "Reinstall Hermes Agent."],
  [/^Choose Hermes Agent's model first/, () => "Choose its model first."],
  [/: add [A-Z0-9_]+ to Desktop's environment\.$/, () => "Needs an environment key."],
  [/, and Desktop's is [A-Z0-9_]+\. Add (an? .+? key) in Settings > Providers\.$/, (m) => `Needs ${m[1]!.replace(/^an? /, "a ").replace(/ \(.*\)/, "")}.`],
  [/which Desktop has no key for\./, () => "No key here for its provider."],
  [/signs in to .+ with an account here/, () => "Its provider needs an account."],
  [/Desktop sends .+ to .+ only\./, () => "Its provider has no key here."],
];

export function agentReasonShort(full: string): string {
  for (const [pattern, short] of RULES) {
    const match = pattern.exec(full);
    if (match !== null) return short(match);
  }
  const first = /^.*?[.!?](?=\s|$)/.exec(full)?.[0] ?? full;
  return first;
}
