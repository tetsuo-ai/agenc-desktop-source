import { MAX_DELIVERY_FILE_BYTES, withFiles } from "../../../../vendor/agenc-wallet/delivery-files.js";
import {
  emptyOutbox,
  EXPORT_COMMAND,
  EXPORT_SECS,
  leaveInOutbox,
  readExport,
  outputRepairs,
} from "../files.js";
import type { JobOptions, JobOutcome } from "../job.js";
import { modelRequestFailure } from "../../jobFailure.js";
import {
  closeJobRoom,
  MAX_COMMAND_SECS,
  openJobRoom,
  runInRoom,
  type RoomAssets,
  type RoomHost,
} from "../room.js";
import { deadlineSignal, monotonicMs } from "../claimClock.js";
import { openModelChannel } from "./channel.js";
import { takeClaimReservation } from "./claimSpend.js";
import { isCodexChoice } from "../../../../shared/paidAgent.js";
import { createCodexProxy, isPlanModel } from "./codex/responses.js";
import { createProviderProxy } from "./provider.js";

import { roomAcpSession } from "../acp/session.js";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { roomPiSession } from "../pi/session.js";
import { roomModelProxy } from "../acp/proxy.js";
import { paidRoomAgents, type AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";

import { roomPermission } from "./permission.js";
export { roomPermission } from "./permission.js";

export async function runRoomAgent(
  options: JobOptions,
  token: string,
  host: RoomHost,
  assets: RoomAssets,
  deadline: number,
): Promise<JobOutcome> {
  const id = options.roomAgent?.id ?? "claude-code";
  const codex = isCodexChoice(id);
  const label = codex ? "Codex" : paidRoomAgents[id];
  const refuse = (reason: string): JobOutcome => ({ ok: false, reason });
  if (options.exchange || options.hooks || options.service || options.reviewInputs?.length)
    return refuse("This job needs room tools that " + label + " cannot use yet.");
  if (options.payCents === null || !Number.isSafeInteger(options.payCents) || options.payCents < 0)
    return refuse("This job needs a known spending limit.");
  if (!options.claimSpend) return refuse("This job needs a wallet spending reservation.");
  if (id === "codex-plan" && !isPlanModel(options.roomAgent?.model)) return refuse("This job has no ChatGPT plan model checked for it.");
  const stop = new AbortController();
  const model = new AbortController();
  const end = () => {
    stop.abort();
    model.abort();
  };
  const left = () => Math.floor((deadline - monotonicMs()) / 1000);
  if (options.signal?.aborted || left() < 1) return refuse("The job stopped.");
  options.signal?.addEventListener("abort", end, { once: true });
  const cutoff = deadlineSignal(deadline, stop.signal);
  cutoff.addEventListener("abort", end, {once:true});
  if (cutoff.aborted) end();
  let room, closeChannel;
  let recordUsage: ReturnType<typeof takeClaimReservation> | undefined;
  try {
    recordUsage = takeClaimReservation(options.claimSpend, options.payCents, options.roomAgent?.identity ?? id, options.claimResume);
    room = await openJobRoom(host, assets, options.roomDir);
    if (options.outboxDir) await emptyOutbox(options.outboxDir);
    const limits = {
      requiresFile: !!options.outputAgreement && (!options.outputAgreement.allowTextOnly || options.outputAgreement.requiredFiles.length > 0),
      firstPrompt: options.request, deadline, recordUsage, meter: recordUsage.meter, current: options.roomAgent?.current, onLoginRefused: options.roomAgent?.onLoginRefused,
    };
    const acp = id === "claude-code" || codex ? undefined : roomModelProxy(id, token, options.payCents, model.signal, undefined, limits);
    const pi = isPiRoomAgent(id);
    const session = !acp ? undefined : pi
      ? roomPiSession(options.request, left, acp.takeCommand)
      : roomAcpSession(id as AcpRoomAgent, options.request, left, acp.takeCommand);
    const protocol = pi ? "pi" : "acp";
    const proxy = codex ? createCodexProxy(id, token, options.payCents, model.signal, undefined, { ...limits, model: options.roomAgent?.model })
      : acp ?? createProviderProxy(token, options.payCents, model.signal, undefined, limits);
    let commands = 0;
    closeChannel = await openModelChannel(
      room.dir,
      async (v) => {
        if (session) {
          if (v && typeof v === "object" && Object.hasOwn(v, protocol)) {
            const frame = v as Record<string, unknown>;
            if (frame[protocol] === "start") return session.start();
            if (frame[protocol] === "message") {
              const reply = session.receive(frame.message);
              const toolGrant = acp?.releaseCommand();
              return toolGrant ? { ...reply, toolGrant } : reply;
            }
            throw new Error("Unknown room message.");
          }
          if (!session.canInfer()) throw new Error("Model request outside the paid turn.");
        } else if (v && typeof v === "object" && "permission" in v) {
          const vote = roomPermission(v.permission, "input" in v ? v.input : null, left());
          if (vote.behavior === "allow") commands++;
          return vote;
        }
        return proxy.request(v);
      },
      model,
    );
    const encoded = Buffer.from(JSON.stringify(options.request)).toString("base64");
    const result = await runInRoom(
      room,
      pi ? "pi-job" : session ? "acp-job " + (id === "antigravity-business" ? "antigravity" : id) : "agent-job " + encoded,
      Math.max(1, Math.min(left(), MAX_COMMAND_SECS)),
      [],
      AbortSignal.any([stop.signal, model.signal]),
      true,
    );
    if (proxy.loginRefused())
      return {
        ok: false,
        reason: codex ? "Sign in to Codex again." : id === "claude-code" ? "Sign in to Claude Code again." : id === "antigravity-business" ? "Sign in to Antigravity again." : "Replace the " + label + " login in Settings > Market.",
        keyMissing: id,
      };
    if (stop.signal.aborted || result.timedOut) return refuse("The " + label + " job stopped or reached its deadline.");
    if (!proxy.finished()) {
      // Codex's proxy says why, in its own words and the provider's identifiers only (`upstreamReason`).
      const why = codex ? (proxy as ReturnType<typeof createCodexProxy>).problem() : null;
      return refuse(modelRequestFailure(why));
    }
    if (result.failure || result.exitCode !== 0) return refuse("The agent stopped before returning its answer.");
    if (result.truncated) return refuse("The agent's answer exceeded the room output limit.");
    await closeChannel();
    closeChannel = undefined;
    const answer: unknown = session ? session.answer() : JSON.parse(result.output)?.answer;
    if (session) commands = session.commands();
    if (typeof answer !== "string" || (acp && !acp.matchesAnswer(answer)) || !answer.trim() || Buffer.byteLength(answer) > MAX_DELIVERY_FILE_BYTES)
      return refuse("The job ended without a usable answer.");
    const costUsd = proxy.costUsd();
    // The export boots without the model device. Keep the deadline for the export too.
    let files: Awaited<ReturnType<typeof leaveInOutbox>> = [];
    if (options.outboxDir && options.filesPrefix) {
      const out = await runInRoom(
        room,
        EXPORT_COMMAND,
        Math.max(1, Math.min(left(), EXPORT_SECS)),
        [],
        stop.signal,
        acp || codex ? "acp-export" : false,
      );
      const parsed = out.failure || out.truncated || out.exitCode !== 0 ? null : readExport(out.output);
      if (!parsed || (options.outputAgreement && outputRepairs(parsed, options.outputAgreement).length))
        return refuse("The room could not verify the promised files.");
      files = await leaveInOutbox(options.outboxDir, parsed.files);
    } else if (
      options.outputAgreement &&
      (!options.outputAgreement.allowTextOnly || options.outputAgreement.requiredFiles.length)
    ) {
      return refuse("This job needs file delivery.");
    }
    const delivery = withFiles(answer.trim(), files, options.filesPrefix ?? "");
    if (stop.signal.aborted || Buffer.byteLength(delivery) > MAX_DELIVERY_FILE_BYTES)
      return refuse("The job could not deliver its answer.");
    return { ok: true, answer: delivery, costUsd, files: files.length, commands, pictures: 0 };
  } catch {
    return refuse("The job room could not finish the " + label + " session.");
  } finally {
    end();
    cutoff.removeEventListener("abort", end);
    options.signal?.removeEventListener("abort", end);
    try {
      await closeChannel?.();
    } finally {
      try { if (room) await closeJobRoom(room); }
      finally { recordUsage?.close(); }
    }
  }
}
