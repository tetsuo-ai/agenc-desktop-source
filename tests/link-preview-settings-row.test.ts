// rt17-a bug 1: Link previews fetch web links only, and the chat look keeps a
// web link a plain link. In the chat look the switch changed nothing, so
// Settings leaves the row out there; the classic look keeps it.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};

async function settingsIn(timeline: boolean) {
  vi.resetModules();
  const agenc = new Proxy({ platform: "darwin", timeline, whisper: {}, gitWorkflowGet: async () => null } as Record<string, unknown>, {
    get: (target, name: string) => (name in target ? target[name] : async () => undefined),
  });
  vi.stubGlobal("window", {
    agenc, location: { search: "" }, localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal("localStorage", storage);
  const view = await import("../src/renderer/src/components/SettingsView.js");
  const { loadSettings } = await import("../src/renderer/src/settings.js");
  const markup = renderToStaticMarkup(createElement(view.SettingsView, {
    initialSection: "general",
    snapshot: { status: "connected", statusDetail: null, agencHome: "/fixture/agenc", homeDir: "/fixture", socketPath: "/fixture/daemon.sock",
      appVersion: "0.1.0-test", sessions: [], agents: [], providers: [], uptimeMs: 1, defaultProvider: "grok", defaultModel: "grok-4.6",
      activeTurns: [], pendingPermissions: [], pendingElicitations: [] } as never,
    settings: { ...loadSettings(), defaultCwd: "/fixture/project" },
    avatarChoice: { kind: "default", index: 0 } as never,
    onChangeSettings: () => {}, onChangeAvatar: () => {},
    onReconnect: async () => {}, onReloadDaemon: async () => {}, projectCwd: "/fixture/project",
    onOpenPlugins: () => {}, onBack: () => {},
    openaiAuthMode: null, openaiAuthModeKnown: true, credentialGeneration: 0, openaiCredentialGeneration: 0,
    onProviderCredentialChanged: () => {}, onOpenAiAuthRefresh: async () => {},
  } as never));
  const found = view.settingsSearchEntries(view.SECTIONS).map((entry) => entry.key);
  return { markup, found };
}

afterEach(() => { stored.clear(); vi.unstubAllGlobals(); });

describe("the Link previews row", () => {
  it("is left out of the chat look, where web links stay plain links", async () => {
    const { markup, found } = await settingsIn(true);
    expect(markup).not.toContain("Link previews");
    expect(markup).not.toContain('data-setting="general.linkPreviews"');
    expect(found).not.toContain("general.linkPreviews");
    expect(markup).toContain("Desktop notifications");
  });

  it("stays in the classic look, where web links get cards", async () => {
    const { markup, found } = await settingsIn(false);
    expect(markup).toContain('data-setting="general.linkPreviews"');
    expect(markup).toContain("Show the title, text and image of links in chats.");
    expect(found).toContain("general.linkPreviews");
  });
});
