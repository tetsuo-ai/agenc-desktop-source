import type { WebContents } from "electron";
import type { Inbox } from "../../shared/messages.js";
import type { WhisperBridge } from "../whisperBridge.js";
import { voicePermissionGate } from "../voicePermission.js";

export type LocalSpeech = Pick<WhisperBridge, "status" | "transcribe" | "releaseOwner">;

// No provider, model installer, command, transcript history or relay access.
// The private page may record one utterance for the currently writable chat.
export function installDictation(wc: WebContents, page: string, focused: () => boolean, speech: LocalSpeech) {
  let target: string | undefined;
  let active: object | undefined;
  let model: "base" | "small" | undefined;
  let timer: NodeJS.Timeout | undefined;
  const gate = voicePermissionGate(wc, page, () => !!active && !!model && focused());
  function stop(interrupt = true) {
    gate.clear();
    clearTimeout(timer);
    model = undefined;
    const owner = active;
    active = undefined;
    if (!owner) return;
    speech.releaseOwner(owner);
    if (interrupt && !wc.isDestroyed()) {
      try { wc.send("messages:interrupt"); } catch { /* The private page was closed. */ }
    }
  }
  wc.ipc.handle("messages:voice", async (event, op: unknown, data?: unknown) => {
    const frame = event.senderFrame;
    const trusted = () => !wc.isDestroyed() && event.sender === wc && frame && frame === wc.mainFrame &&
      frame === event.senderFrame && frame.url === page;
    if (!trusted()) return null;
    if (op === "cancel") { stop(false); return null; }
    if (!target || !focused()) return null;
    if (op === "start" && !active && data === undefined) {
      const owner = active = {};
      try {
        const status = await speech.status(owner);
        if (owner !== active || !trusted() || !focused() || !status.available) return "unavailable";
        model = status.models.find(m => m.id === "base" && m.installed)?.id ??
          status.models.find(m => m.id === "small" && m.installed)?.id;
        if (!model) return "model";
        gate.arm();
        timer = setTimeout(stop, 35_000);
        return "ready";
      } catch {
        return "unavailable";
      } finally {
        if (owner === active && !model) stop(false);
      }
    }
    if (op !== "transcribe" || !active || !model || typeof data !== "string") return null;
    const owner = active;
    const selected = model;
    model = undefined;
    gate.clear();
    clearTimeout(timer);
    try {
      // WhisperBridge validates the bounded 16 kHz PCM WAV before local dispatch.
      const reply = await speech.transcribe(owner, { requestId: "draft", data, model: selected, language: "auto" });
      return owner === active && trusted() && focused() && reply.provider === "local" &&
        !reply.text.includes("\0") && Buffer.byteLength(reply.text) <= 16_384 ? reply.text.trim() : null;
    } catch {
      return null;
    } finally {
      if (owner === active) stop(false);
    }
  });
  return {
    stop,
    invalidate() { target = undefined; stop(); },
    observe(inbox: Inbox) {
      const c = inbox.state === "open" && inbox.current;
      const next = inbox.state === "open" && !inbox.signedOut && c && c.safety && !c.request && !c.changed && !c.stopped && !c.checkingDevice
        ? JSON.stringify([inbox.account, c.chat, c.account, c.safety]) : undefined;
      if (next !== target) stop();
      target = next;
    },
  };
}
