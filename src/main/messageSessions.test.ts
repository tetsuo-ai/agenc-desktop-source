import { expect, it, vi } from "vitest";
import { messageSessions, requiresAsk } from "./messageSessions.js";
import type { SessionInfo } from "../shared/types.js";

function fixture() {
  let turn: string | false | undefined = "owner";
  let info: SessionInfo = { sessionId:"one", status:"active", permissionMode:"default", model:"selected" };
  const host = messageSessions({info:()=>info,turn:()=>turn},{
    info:()=>({...info,outsideAgent:"claude-code"}),turn:()=>turn,
  });
  const closed = vi.fn();
  host.bind(closed);
  return {host, closed, update: (patch: Partial<SessionInfo>)=>{info = {...info,...patch};},
    live: (value: typeof turn)=>{turn=value;}};
}
it.each(["core","claude-code"])("%s grants stay in Ask and end with the original session",async agent=>{
  const { host,closed,live }=fixture();
  expect(await host.restrictToAsk("one",agent)).toBe(true);
  const started = vi.fn();
  host.bind(closed, started);
  (agent === "core" ? host.outside : host.core).starting?.("one", true);
  expect(started).not.toHaveBeenCalled();
  (agent === "core" ? host.core : host.outside).starting?.("one", true);
  expect(started).toHaveBeenCalledExactlyOnceWith("one", true);
  live(undefined);
  expect(host.valid("one",agent)).toBe(true);
  expect(host.valid("two",agent)).toBe(false);
  for (const mode of ["plan","acceptEdits","bypassPermissions"] as const)
    expect(requiresAsk(host.core,"one",mode)).toBe(true);
  expect(requiresAsk(host.core,"one","default")).toBe(false);
  (agent==="core"?host.outside:host.core).disconnect();
  expect(closed).not.toHaveBeenCalled();
  (agent==="core"?host.core:host.outside).disconnect();
  expect(closed).toHaveBeenCalledWith("one");
  expect(host.valid("one",agent)).toBe(false);
  expect(requiresAsk(host.core,"one","bypassPermissions")).toBe(false);
});
it("requires a real local turn and the same session and provider",async()=>{
  const {host,live,update}=fixture();
  live(false);
  expect(await host.restrictToAsk("one","core")).toBe(false);
  live(undefined);
  expect(await host.restrictToAsk("one","core")).toBe(false);
  live("user");
  expect(await host.restrictToAsk("one","codex")).toBe(false);
  expect(await host.restrictToAsk("one","core")).toBe(true);
  update({model:"changed"});
  expect(host.valid("one","core")).toBe(false);
});
it.each([{permissionMode:"plan"},{permissionMode:"bypassPermissions"},{permissionMode:"acceptEdits"},
  {permissionMode:undefined},{parentThreadId:"parent"},{goalRunSession:true},{status:"closed"}] as const)
("declines ineligible sessions %o", async patch=>{
  const {host,update}=fixture();update(patch);
  expect(await host.restrictToAsk("one","core")).toBe(false);
});

it("binds automatic answers only to the owner's active Claude Code turn with a known goal", async () => {
  let turn: string | undefined = "local owner";
  let goal: string | undefined = "Count the lots";
  let agent: "claude-code" | "codex" = "claude-code";
  let effort = "high";
  const core = {info: (id:string):SessionInfo => ({sessionId:id,permissionMode:"default",model:"sonnet"}),turn:()=>turn};
  const source = { ...core, info:(id:string) => ({...core.info(id),outsideAgent:agent,reasoningEffort:effort}),
    goal:()=>goal,display:vi.fn() };
  const engine = vi.fn(async () => "Answer");
  let capable = false;
  const policy = messageSessions(core, source, engine, () => capable);
  expect(policy.idle("one",agent)).toBeUndefined();
  capable = true;
  expect(policy.idle("one","core")).toBeUndefined();
  agent = "codex";
  expect(policy.idle("one",agent)).toBeUndefined();
  agent = "claude-code";
  const binding = policy.idle("one",agent)!;
  goal = undefined;
  expect(policy.idle("one",agent)).toBeUndefined();
  expect(binding.goal).toBe("Count the lots");
  const signal = new AbortController().signal;
  await expect(binding.reply("Brief",signal)).rejects.toThrow();
  turn = undefined;
  expect(await binding.reply("Brief",signal)).toBe("Answer");
  expect(engine).toHaveBeenCalledWith(expect.objectContaining({model:"sonnet",reasoningEffort:"high"}),"Brief",signal);
  effort = "low";
  await expect(binding.reply("Brief",signal)).resolves.toBe("Answer");
  expect(engine).toHaveBeenLastCalledWith(expect.objectContaining({reasoningEffort:"low"}),"Brief",signal);
  const started = vi.fn();
  policy.bind(vi.fn(), started);
  policy.outside.starting?.("one", true);
  expect(started).toHaveBeenCalledWith("one", true);
});
