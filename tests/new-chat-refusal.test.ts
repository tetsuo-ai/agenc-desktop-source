/**
 * A new chat Core refuses (the chat look): the welcome view's error box says
 * the reason in the agent menu's words, "xAI Grok needs a key" with Add key,
 * instead of Core's raw refusal ("AgencRpcError: grok authentication failed
 * (HTTP 401): ..."). Desktop's own sentences keep their words. With the switch
 * off the box shows the raw words as before.
 */
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The box is called as a plain function to press its buttons: its one piece of state stays at its start.
vi.mock("react", async (original) => ({
  ...await original<typeof import("react")>(),
  useState: <T,>(initial: T) => [initial, () => {}] as const,
}));
import { newChatFailure } from "../src/renderer/src/coreRefusal.js";
import { QuickStartError } from "../src/renderer/src/components/QuickStartError.js";

/**
 * What the renderer received when Core's default provider had no key
 * evidence/basic-core-unconfigured/e2e-main.log; w20-polish evidence/item3): Electron's
 * wrapper around the main process's AgencRpcError from agent.create.
 */
const noKey = new Error("Error invoking remote method 'agenc:createSession': AgencRpcError: grok authentication failed (HTTP 401): grok provider requires credentials. Set XAI_API_KEY or GROK_API_KEY.");

function box(error: Parameters<typeof QuickStartError>[0]["error"] | null, onDismiss = () => {}): string {
  return renderToStaticMarkup(createElement(QuickStartError, { error: error!, onDismiss }));
}

function buttons(element: ReactElement): ReactElement<{ onClick: () => void; children: unknown }>[] {
  const children = (element.props as { children: unknown[] }).children.flat();
  return children.filter((child): child is ReactElement<{ onClick: () => void; children: unknown }> =>
    isValidElement(child) && child.type === "button");
}

describe("the welcome view's error box, with the chat look", () => {
  beforeEach(() => { vi.stubGlobal("window", { agenc: { timeline: true } }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("says a provider with no key as the agent menu does: the provider's name and Add key", () => {
    const html = box(newChatFailure(noKey, () => {}));
    expect(html).toBe('<div class="quickstart-error"><span class="quickstart-error-text" role="alert">xAI Grok needs a key</span>' +
      '<button type="button" class="btn-secondary">Add key</button><button class="btn-secondary">Dismiss</button></div>');
    expect(html).not.toMatch(/AgencRpcError|HTTP 401|XAI_API_KEY|remote method/);
  });

  it("Add key closes the box and opens Settings > Providers", () => {
    const openProviders = vi.fn();
    const onDismiss = vi.fn();
    const element = QuickStartError({ error: newChatFailure(noKey, openProviders)!, onDismiss }) as ReactElement;
    const add = buttons(element).find((button) => button.props.children === "Add key")!;
    add.props.onClick();
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(openProviders).toHaveBeenCalledOnce();
  });

  it("keeps Core's words when they are plain, and says one sentence for words a person cannot read", () => {
    const plain = "The daemon is at its session limit. Close a chat, then try again.";
    expect(box(newChatFailure(new Error(`Error invoking remote method 'agenc:createSession': AgencRpcError: ${plain}`), () => {})))
      .toContain(`>${plain}</span><button class="btn-secondary">Dismiss</button>`);
    expect(box(newChatFailure(new Error("Error invoking remote method 'agenc:createSession': AgencRpcError: Provider error (HTTP 500): upstream timeout {\"code\":-32603}"), () => {})))
      .toContain(">Could not start the chat.</span>");
  });

  it("a daemon that looks stuck still offers Restart daemon, under the plain sentence", () => {
    const html = box(newChatFailure(new Error("Error invoking remote method 'agenc:createSession': AgencRpcError: agent.create timed out after 30000ms"), () => {}));
    expect(html).toBe('<div class="quickstart-error"><span class="quickstart-error-text" role="alert">Could not start the chat.</span>' +
      '<button class="btn-secondary">Restart daemon</button><button class="btn-secondary">Dismiss</button></div>');
  });

  it("keeps Desktop's own sentences, which say what to do: only Core's refusal is reworded", () => {
    // gitWorkflow.ts, a welcome "new worktree" on a project whose git settings name a program; windowsShell.ts.
    for (const own of [
      "This project's own git settings name a program for git to run (core.fsmonitor), so AgenC did not make a worktree. Start the chat without one, or remove that setting.",
      "AgenC needs Git Bash to run sessions on Windows, and it is not installed. Install Git for Windows from https://gitforwindows.org/ in its default location, then restart AgenC. If Git is already installed somewhere else, set AGENC_SHELL to the full path of its bash.exe and restart AgenC.",
    ]) {
      const error = new Error(`Error invoking remote method 'agenc:createSession': Error: ${own}`);
      expect(newChatFailure(error, () => {})).toBeNull();
      // App then hands the box the message, as before.
      expect(box(error.message)).toContain(`>${own.replaceAll("'", "&#x27;")}</span><button class="btn-secondary">Dismiss</button>`);
    }
  });
});

describe("the welcome view's error box, with the switch off", () => {
  beforeEach(() => { vi.stubGlobal("window", { agenc: {} }); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("shows Core's words as before, without Electron's wrapper", () => {
    expect(box(noKey.message)).toBe('<div class="quickstart-error"><span class="quickstart-error-text">AgencRpcError: grok authentication failed ' +
      '(HTTP 401): grok provider requires credentials. Set XAI_API_KEY or GROK_API_KEY.</span><button class="btn-secondary">Dismiss</button></div>');
    expect(box("Error invoking remote method 'agenc:createSession': Error: agent.create timed out after 30000ms"))
      .toContain('agent.create timed out after 30000ms</span><button class="btn-secondary">Restart daemon</button>');
  });
});
