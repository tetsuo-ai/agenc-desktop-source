/**
 * A Pi chat without Market tools says so once, with where to connect Pi, and
 * Pi's instructions from Desktop keep Market actions inside Market (rt12-b bug 2).
 */
import { describe, expect, it } from "vitest";
import { PiEngine } from "./piEngine.js";
import type { OutsideAgentEvent } from "./engine.js";
import { FakeProcess } from "./fakeProcess.js";
import { buildHarnessLaunch } from "../harnesses.js";
import { PI_MARKET_INSTRUCTIONS, PI_NO_MARKET_NOTICE } from "./piMarket.js";

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

function quickPi(answer?: string) {
  return new FakeProcess((message, proc) => {
    if (message.type === "get_state") proc.emit({ id: message.id, type: "response", command: "get_state", success: true, data: { sessionId: "pi-s1" } });
    else if (message.type === "prompt") {
      proc.emit({ id: message.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
      if (answer !== undefined) {
        proc.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: answer.slice(0, 20) } });
        proc.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: answer.slice(20) } });
        proc.emit({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: answer } });
      }
      proc.emit({ type: "agent_settled", aborted: false });
    }
  });
}

async function notices(connected: boolean | undefined, turns: number, answer?: string): Promise<string[]> {
  const process = quickPi(answer);
  const engine = new PiEngine({ spawn: async () => process, ...(connected !== undefined ? { marketConnected: () => connected } : {}) });
  const events: OutsideAgentEvent[] = [];
  engine.onEvent(event => events.push(event));
  for (let turn = 0; turn < turns; turn += 1) { await engine.send("post a request on Market"); await flush(); }
  return events.flatMap(event => event.type === "notice" ? [event.text] : []);
}

describe("a Pi chat and Market", () => {
  it("says once, inside the first turn, that Pi is not connected to Market here and where to connect it", async () => {
    expect(await notices(false, 3)).toEqual(["Pi is not connected to Market here. Connect it in Market > Your agents."]);
    expect(PI_NO_MARKET_NOTICE).not.toMatch(/—/);
  });

  it("says it once in all: not again when Pi's own answer already said it (rt14-b)", async () => {
    expect(await notices(false, 2, `${PI_NO_MARKET_NOTICE}`)).toEqual([]);
    expect(await notices(false, 2, "I cannot post here: pi is not connected to market here. Connect it in Market > Your agents.")).toEqual([]);
  });

  it("says it after Pi's answer when the answer did not, inside that turn", async () => {
    const process = quickPi("I can't do Market actions in this chat.");
    const engine = new PiEngine({ spawn: async () => process, marketConnected: () => false });
    const order: string[] = [];
    engine.onEvent(event => {
      if (event.type === "notice") order.push(`notice:${event.text}`);
      else if (event.type === "message") order.push("answer");
      else if (event.type === "turn_completed") order.push("end");
    });
    await engine.send("post a request on Market"); await flush();
    expect(order).toEqual(["answer", `notice:${PI_NO_MARKET_NOTICE}`, "end"]);
  });

  it("says nothing when Pi is connected in Market", async () => {
    expect(await notices(true, 2)).toEqual([]);
  });

  it("tells Pi that Market actions go through Market only, never another wallet, kit or marketplace program", () => {
    const launch = buildHarnessLaunch("pi", { cliPath: "/usr/bin/pi", configDir: "/tmp/x", instructions: "Use market_find.",
      bridge: { command: "/opt/AgenC/agenc", args: ["bridge.mjs"], env: {} } });
    expect(launch.args[0]).toBe("--append-system-prompt");
    expect(launch.args[1]).toBe(`Use market_find. ${PI_MARKET_INSTRUCTIONS}`);
    expect(PI_MARKET_INSTRUCTIONS).toMatch(/agenc_market tools only/);
    expect(PI_MARKET_INSTRUCTIONS).toMatch(/Never use another wallet, kit, marketplace program/);
    expect(PI_MARKET_INSTRUCTIONS).toContain(PI_NO_MARKET_NOTICE);
  });
});
