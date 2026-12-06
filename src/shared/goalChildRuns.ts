/**
 * The child run whose final message narrates a stage, named the way Core
 * names it (VerifiedChangeWorkflowController): `<run>:plan#N`,
 * `<run>:implement#N`, `<run>:verify-agent#N` and `<run>:review#N`. The
 * verify stage's child is the verification agent, `verify-agent`: asking for
 * `<run>:verify#N` found no run, so the verdict never reached the chat.
 * Intake, worktree and finalize have no child and say nothing.
 */
export function goalStageChildRunId(
  runId: string,
  stage: string,
  attempt: number,
): string | null {
  const name = stage.replace(/^workflow\./, "");
  const child = name === "verify" ? "verify-agent" : name;
  if (child !== "plan" && child !== "implement" && child !== "verify-agent" && child !== "review") {
    return null;
  }
  return `${runId}:${child}#${attempt}`;
}
