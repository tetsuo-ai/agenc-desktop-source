import { afterEach, expect, it, vi } from "vitest";
import { installMiniDom } from "./helpers/mini-dom.js";

afterEach(() => vi.unstubAllGlobals());

it.each([
  [undefined, "starting the run"],
  ["", "starting the run"],
  [" \t ", "starting the run"],
  ["workflow.", "starting the run"],
  ["workflow.___", "starting the run"],
  [" workflow. __ _ ", "starting the run"],
  ["collect_evidence", "collect evidence"],
  ["workflow.__check__the_patch_", "check the patch"],
] as const)("shows a readable label for %j without sending a run command", async (stage, label) => {
  const { window, document } = installMiniDom();
  const request = vi.fn();
  const save = vi.fn();
  vi.stubGlobal("fetch", request);
  Object.assign(window, { setInterval, clearInterval, fetch: request, localStorage: { setItem: save } });
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GoalStageLine } = await import("../src/renderer/src/components/GoalStageLine.js");
  const root = createRoot(document.createElement("div") as unknown as Element);
  const command = vi.fn();
  try {
    await act(async () => {
      root.render(createElement(GoalStageLine, { stage, onPause: command, onResume: command, onCancel: command }));
    });
    expect(document.querySelector(".goal-stage-name")?.textContent).toBe(label);
    expect(document.querySelector(".goal-stage-text")?.getAttribute("title")?.split("\n")[0]).toBe(label);
    expect(document.querySelectorAll("button").map(button => button.getAttribute("aria-label")))
      .toEqual(["Pause Goal", "Cancel Goal"]);
    expect(command).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps the exact labels for known stages with or without the workflow prefix", async () => {
  const { goalStageLabel } = await import("../src/renderer/src/components/GoalStageLine.js");
  for (const [stage, label] of Object.entries({
    intake: "reading the goal",
    worktree: "taking a worktree",
    plan: "planning the change",
    implement: "making the change",
    verify: "proving it",
    review: "independent review",
    finalize: "recording the result",
  })) {
    expect(goalStageLabel(stage)).toBe(label);
    expect(goalStageLabel(`workflow.${stage}`)).toBe(label);
  }
});
