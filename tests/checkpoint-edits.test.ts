import { describe, expect, it } from "vitest";
import { editedText, toolEdits } from "../src/main/checkpointEdits";
import { checkpointEvents } from "../src/main/checkpointEvents";

describe("attributing edits", () => {
  it("reconstructs only an unambiguous patch against the checkpoint bytes", () => {
    const [edit] = toolEdits("apply_patch", { input: "*** Begin Patch\n*** Update File: a\n@@\n-start\n+end\n*** End Patch" });
    expect(editedText("start\n", edit!)).toBe("end\n");
    expect(editedText("start\nstart\n", edit!)).toBeUndefined();
    expect(editedText("someone else's text\n", edit!)).toBeUndefined();
    expect(toolEdits("Bash", { command: "echo end > a" })).toEqual([]);
  });
  it("matches completed outside steps to the submitting conversation and turn", async () => {
    const saved: string[] = [];
    const events = checkpointEvents(async (_chat, _turn, edits) => { saved.push(...edits.map(e => e.path)); });
    events.begin("s", "m");
    await events.observe({ kind: "turn-state", turn: { sessionId:"s", operationId:"o", clientMessageId:"m", turnId:"t",
      phase:"streaming", startedAt:"now", permissionRequestIds:[], elicitationRequestIds:[] } });
    for (const [id, state] of [["child","done"],["t","failed"],["t","done"]] as const) {
      await events.observe({ kind:"outside-turn", sessionId:"s", turn:{id,source:"outside",agent:{kind:"claude-code"},
        startedAt:1,usage:{mark:"missing"}}, order:[], parts:[{ type:"step",kind:"write",id:state,state,
          tool:"Write",input:{file_path:id,content:"Hello"} }] });
    }
    await events.observe({ kind:"turn-result", sessionId:"s", clientMessageId:"m",
      result:{exitCode:0,stopReason:"completed",finalMessage:"Done"} });
    expect(saved).toEqual(["t"]);
  });
});
