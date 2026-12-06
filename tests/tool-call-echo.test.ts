import { describe, expect, it } from "vitest";
import { visibleToolCallEchoText } from "../src/renderer/src/toolCallEcho.js";
import { visibleTranscriptItemsFrom, promptNavigationItemsFrom } from "../src/renderer/src/components/Transcript.js";
import type { TranscriptItem } from "../src/renderer/src/sessionProjection.js";

const echo = "<function=spawn_agent>\n<parameter=message>\nResearch this, using https://example.com/secret.png\n</parameter>\n<parameter=task_name>\ngold_demand_flows\n</parameter>\n</function>\n</tool_call>";

describe("assistant tool-call echo presentation", () => {
  it("removes the actual Qwen shape without turning subagent instructions into prose", () => {
    expect(visibleToolCallEchoText(`First teammate is running.\n\n${echo}`)).toEqual({
      text: "First teammate is running.", hidden: true,
    });
  });

  it("handles wrapped and repeated calls while retaining surrounding narration", () => {
    const result = visibleToolCallEchoText(`Working.\n<tool_call>\n${echo}\n${echo}\nDone.`);
    expect(result.text).toBe("Working.\n\n\nDone.");
    expect(result.hidden).toBe(true);
    expect(result.text).not.toContain("example.com");
  });

  it("never flashes a protocol prefix when chunks split inside tags or parameters", () => {
    for (let end = 1; end <= echo.length; end += 1) {
      expect(visibleToolCallEchoText(`Working.\n${echo.slice(0, end)}`, true).text).toBe("Working.");
    }
    const wrapped = `<tool_call>\n${echo}`;
    for (let end = 1; end <= wrapped.length; end += 1) {
      expect(visibleToolCallEchoText(wrapped.slice(0, end), true).text).toBe("");
    }
  });

  it.each([
    `\`\`\`xml\n${echo}\n\`\`\``,
    `~~~~xml\n${echo}\n~~~~`,
    echo.split("\n").map((line) => `    ${line}`).join("\n"),
    echo.split("\n").map((line) => `> ${line}`).join("\n"),
    `Use \`${echo.replaceAll("\n", " ")}\` as an example.`,
    `Example: \`\n${echo}\n\``,
    `Example: \`\`\n${echo}\n\`\``,
    "\\<function=spawn_agent>\n\\<parameter=message>example",
    "The tag <function=spawn_agent> is an example.",
    "<functionality>normal XML</functionality>",
    "<function=name>ordinary content, not parameters</function>",
    "<tool_call>{\"name\":\"Brief\",\"arguments\":{\"message\":\"Hello\"}}</tool_call>",
  ])("preserves code, quotations and non-protocol content: %s", (text) => {
    expect(visibleToolCallEchoText(text)).toEqual({ text, hidden: false });
    expect(visibleToolCallEchoText(text, true)).toEqual({ text, hidden: false });
  });

  it("does not remove an incomplete ambiguous tag after streaming ends", () => {
    expect(visibleToolCallEchoText("<fun").text).toBe("<fun");
    expect(visibleToolCallEchoText("<functionality", true).text).toBe("<functionality");
  });

  it("does not end an echo at a literal closing-function tag inside an argument", () => {
    const literal = echo.replace("Research this,", "Explain the literal </function> safely. SECRET_ARGUMENT_REMAINDER,");
    expect(visibleToolCallEchoText(`Working.\n${literal}\nDone.`).text).toBe("Working.\n\nDone.");
    for (let end = 1; end <= literal.length; end += 1) {
      expect(visibleToolCallEchoText(literal.slice(0, end), true).text).toBe("");
    }
  });

  it("projects chat and navigation without changing canonical text or native tool events", () => {
    const tool: TranscriptItem = { kind: "tool", id: "call", requestId: "call", toolName: "spawn_agent", state: "done" };
    const items: TranscriptItem[] = [
      { kind: "user", id: "user", text: echo },
      { kind: "assistant", id: "reply", text: `Working.\n${echo}` },
      tool,
    ];
    const projected = visibleTranscriptItemsFrom(items);
    expect(projected[0]).toBe(items[0]);
    expect(projected[2]).toBe(tool);
    expect(projected[1]).toMatchObject({ text: "Working." });
    expect(items[1]).toMatchObject({ text: `Working.\n${echo}` });
    expect(promptNavigationItemsFrom(projected)[0]?.preview).toBe("Working.");
  });

  it("does not invent execution or silently finish a tool-only malformed reply", () => {
    const items: TranscriptItem[] = [
      { kind: "user", id: "u", text: "Research" },
      { kind: "assistant", id: "a", text: echo },
    ];
    expect(visibleTranscriptItemsFrom(items, true)[1]).toMatchObject({ text: "" });
    expect(visibleTranscriptItemsFrom(items)[1]).toMatchObject({ text: expect.stringContaining("No tool execution was recorded") });
    expect(visibleTranscriptItemsFrom([
      ...items,
      { kind: "tool", id: "t", requestId: "t", toolName: "spawn_agent", state: "done" },
    ])[1]).toMatchObject({ text: "" });
  });
});
