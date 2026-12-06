import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ state: {
  unsentText: "Keep this voice message" as string | null,
  canRetryUnsent: true,
  unsentDeliveryUncertain: false,
  error: null as string | null,
} }));
vi.mock("../src/renderer/src/whisperMode.js", () => ({
  useWhisperMode: () => fixture.state,
  isWhisperAvailable: () => true,
  isWhisperPreview: () => false,
  retryWhisperTranscript: vi.fn(), discardWhisperTranscript: vi.fn(), dismissWhisperError: vi.fn(),
}));
import { WhisperRecovery } from "../src/renderer/src/components/WhisperRecovery.js";
const render = () => renderToStaticMarkup(createElement(WhisperRecovery));

beforeEach(() => {
  fixture.state = { unsentText: "Keep this voice message", canRetryUnsent: true,
    unsentDeliveryUncertain: false, error: null };
});

it("makes retained text and recovery actions available inline", () => {
  const html = render();
  expect(html).toContain("Unsent voice message");
  expect(html).toContain("Keep this voice message");
  for (const action of ["Retry send", "Copy text", "Discard"]) expect(html).toContain(action);
  expect(html).not.toContain('disabled=""');
});

it("warns about unknown delivery instead of claiming the message was unsent", () => {
  fixture.state.unsentDeliveryUncertain = true;
  fixture.state.canRetryUnsent = false;
  fixture.state.error = "Unknown delivery";
  const html = render();
  expect(html).toContain("Voice message delivery unconfirmed");
  expect(html).toContain('role="alert"');
  expect(html).toContain("Check the original chat before sending again.");
  expect(html).toContain('disabled=""');
  expect(html).not.toContain("Unsent voice message");
});

it("keeps a foreign-chat refusal copyable without enabling retry", () => {
  fixture.state.canRetryUnsent = false;
  const html = render();
  expect(html).toContain("Keep this voice message");
  expect(html).toContain('disabled=""');
  expect(html).not.toContain("delivery unconfirmed");
});

it("renders nothing after recovery and still exposes microphone errors", () => {
  fixture.state.unsentText = null;
  expect(render()).toBe("");
  fixture.state.error = "Microphone disconnected";
  expect(render()).toContain("Microphone disconnected");
  expect(render()).toContain("Dismiss");
});
