/**
 * The composer's controls in the chat's look (timeline switch on): one round
 * send button with the shared action's enable rules and no microphone at rest
 * (Whisper starts from the header's own button there); while Whisper starts or
 * listens, its animated capsule sits beside send and stops it; a turn under
 * way puts a stop in the same circle; open-in-CLI is an icon whose words name it; the model
 * trigger's effort takes its grey from the look's stylesheet. With the switch
 * off the one shared action, its microphone, and the coloured effort stay as
 * they were.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";

import { ComposerAction, type ComposerActionProps } from "../src/renderer/src/components/ComposerAction.js";
import { ModelEffortPill } from "../src/renderer/src/components/ModelEffortPill.js";
import { OpenInCliButton } from "../src/renderer/src/components/OutsideChatControls.js";
import type { OutsideChatState } from "../src/shared/outsideAgents.js";

const base: ComposerActionProps = {
  running: false, hasContent: false, sendDisabled: false, voiceDisabled: false, typing: false,
  whisperAvailable: true, whisperPreparing: false, onSend() {}, onStop() {}, onToggleWhisper() {},
};
const action = (props: Partial<ComposerActionProps>): string =>
  renderToStaticMarkup(createElement(ComposerAction, { ...base, ...props }));
const buttons = (html: string): string[] => [...html.matchAll(/<button([^>]*)>/g)].map(match => match[1]!);

describe("composer action", () => {
  it("keeps the one shared action with the switch off", () => {
    const shared = buttons(action({}));
    expect(shared).toHaveLength(1);
    expect(shared[0]).toContain('data-action="voice"');
    expect(buttons(action({ hasContent: true }))[0]).toContain('data-action="send"');
  });

  it("draws one round send, no microphone, that rests until there is something to send", () => {
    const only = buttons(action({ look: true }));
    expect(only).toHaveLength(1);
    expect(only[0]).toContain('class="send-btn composer-action composer-send"');
    expect(only[0]).toContain('aria-label="Send message"');
    expect(only[0]).toContain("disabled");
    expect(action({ look: true })).not.toMatch(/Whisper/);
    expect(buttons(action({ look: true, hasContent: true }))[0]).not.toContain("disabled");
    expect(buttons(action({ look: true, hasContent: true, sendDisabled: true }))[0]).toContain("disabled");
  });

  it("puts the stop square in the same circle while a turn runs", () => {
    const [send] = buttons(action({ look: true, running: true, hasContent: true, sendDisabled: true }));
    expect(send).toContain('data-action="stop"');
    expect(send).toContain('aria-label="Stop response"');
    expect(send).not.toContain("disabled");
  });

  it("shows Whisper's animated capsule beside send while it starts, and lets it own sending", () => {
    const html = action({ look: true, hasContent: true, whisperPreparing: true });
    const [capsule, send] = buttons(html);
    expect(buttons(html)).toHaveLength(2);
    expect(capsule).toContain('class="composer-action composer-mic"');
    expect(capsule).toContain('data-action="whisper-stop"');
    expect(capsule).toContain('aria-label="Cancel starting Whisper"');
    expect(capsule).not.toContain("disabled");
    expect(html).toContain('class="composer-action-whisper-wave"');
    expect(send).toContain('data-action="send"');
    expect(send).toContain("disabled");
  });

  it("draws no capsule where Whisper is not available, even while one starts elsewhere", () => {
    const only = buttons(action({ look: true, hasContent: true, whisperAvailable: false, whisperPreparing: true }));
    expect(only).toHaveLength(1);
    expect(only[0]).toContain('data-action="send"');
  });
});

describe("open in the CLI", () => {
  const state: OutsideChatState = { reportedModel: "gpt-6-astra", reportedEffort: "high", pick: null, pickPending: false, hasConversation: true, openInCli: false };
  const render = (): string => renderToStaticMarkup(createElement(OpenInCliButton, { sessionId: "oa-1", harness: "codex", state, running: false }));
  const globals = globalThis as { window?: unknown };
  afterEach(() => { delete globals.window; });

  it("keeps its words on screen with the switch off", () => {
    expect(render()).toContain("<span>Open in Codex</span>");
  });

  it("is an icon whose tooltip and accessible name keep its words with the switch on", () => {
    globals.window = { agenc: { timeline: true } };
    const html = render();
    expect(html).toContain('title="Open in Codex"');
    expect(html).toContain('aria-label="Open in Codex"');
    expect(html).not.toContain("<span>Open in Codex</span>");
  });
});

describe("model trigger", () => {
  const pill = (parity: boolean): string => renderToStaticMarkup(createElement(ModelEffortPill, {
    modelLabel: "Claude Sonnet 5", modelValue: "claude-sonnet-5", providerId: "anthropic",
    modelOptions: [{ value: "claude-sonnet-5", label: "Claude Sonnet 5" }], effortValue: "high",
    onPickModel() {}, onPickEffort() {}, onBrowseAll() {},
    ...(parity ? { onMenuChange() {} } : {}),
  }));

  it("colours the effort with the switch off and leaves its grey to the look with it on", () => {
    expect(pill(false)).toMatch(/class="mep-pill-effort" style="color:[^"]+"/);
    expect(pill(true)).toContain('class="mep-pill-effort">');
  });
});
