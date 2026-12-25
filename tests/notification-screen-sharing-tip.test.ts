// Desktop notifications can appear while the screen is shared. The row's
// helper text says so and says where to turn alerts off, and the switch
// points at that text as its accessible description in both toggle states.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const stored = new Map<string, string>();
const writes: string[] = [];
const storage = {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => { writes.push(key); stored.set(key, value); },
  removeItem: (key: string) => { stored.delete(key); },
};

const NOTIFICATIONS_KEY = "agenc-desktop:notifications";

async function renderGeneral(notifications: boolean) {
  vi.resetModules();
  stored.clear();
  writes.length = 0;
  stored.set(NOTIFICATIONS_KEY, notifications ? "1" : "0");
  const agenc = new Proxy({ platform: "darwin", timeline: false, whisper: {}, gitWorkflowGet: async () => null } as Record<string, unknown>, {
    get: (target, name: string) => (name in target ? target[name] : async () => undefined),
  });
  vi.stubGlobal("window", {
    agenc, location: { search: "" }, localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  vi.stubGlobal("localStorage", storage);
  const view = await import("../src/renderer/src/components/SettingsView.js");
  const { loadSettings } = await import("../src/renderer/src/settings.js");
  const settings = { ...loadSettings(), defaultCwd: "/fixture/project" };
  const onChangeSettings = vi.fn();
  const markup = renderToStaticMarkup(createElement(view.SettingsView, {
    initialSection: "general",
    snapshot: { status: "connected", statusDetail: null, agencHome: "/fixture/agenc", homeDir: "/fixture", socketPath: "/fixture/daemon.sock",
      appVersion: "0.1.0-test", sessions: [], agents: [], providers: [], uptimeMs: 1, defaultProvider: "grok", defaultModel: "grok-4.6",
      activeTurns: [], pendingPermissions: [], pendingElicitations: [] } as never,
    settings,
    avatarChoice: { kind: "default", index: 0 } as never,
    onChangeSettings, onChangeAvatar: () => {},
    onReconnect: async () => {}, onReloadDaemon: async () => {}, projectCwd: "/fixture/project",
    onOpenPlugins: () => {}, onBack: () => {},
    openaiAuthMode: null, openaiAuthModeKnown: true, credentialGeneration: 0, openaiCredentialGeneration: 0,
    onProviderCredentialChanged: () => {}, onOpenAiAuthRefresh: async () => {},
  } as never));
  return { markup, settings, onChangeSettings, storedValue: stored.get(NOTIFICATIONS_KEY), writes: [...writes] };
}

function notificationsSwitch(markup: string): string {
  const match = markup.match(/<button[^>]*aria-label="Desktop notifications"[^>]*>/);
  expect(match, "Desktop notifications switch").not.toBeNull();
  return match![0];
}

function attr(tag: string, name: string): string | undefined {
  return tag.match(new RegExp("\\s" + name + '="([^"]*)"'))?.[1];
}

function textOfId(markup: string, id: string): string | undefined {
  const match = markup.match(new RegExp('<([a-z]+)[^>]*\\sid="' + id + '"[^>]*>([\\s\\S]*?)</\\1>'));
  return match?.[2]?.replace(/<[^>]+>/g, "").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
}

afterEach(() => { stored.clear(); writes.length = 0; vi.unstubAllGlobals(); });

describe("the Desktop notifications screen-sharing tip", () => {
  it("shows helper text by Desktop notifications about screen sharing and where to turn alerts off", async () => {
    const { markup } = await renderGeneral(true);
    const start = markup.indexOf('data-setting="general.notifications"');
    expect(start).toBeGreaterThan(-1);
    const row = markup.slice(start, start + 1400);
    expect(row).toContain("Desktop notifications");
    expect(row).toMatch(/screen sharing/);
    expect(row).toMatch(/Turn them off here/);
    expect(row).toMatch(/Do Not Disturb or notification settings/);
  });

  for (const notifications of [true, false]) {
    it("gives the switch that helper text as its accessible description when notifications are " + (notifications ? "on" : "off"), async () => {
      const { markup } = await renderGeneral(notifications);
      const control = notificationsSwitch(markup);
      expect(attr(control, "aria-checked")).toBe(String(notifications));
      const describedBy = attr(control, "aria-describedby");
      expect(describedBy, "aria-describedby").toBeTruthy();
      const description = textOfId(markup, describedBy!);
      expect(description).toBeDefined();
      expect(description).toMatch(/screen sharing/);
      expect(description).toMatch(/Turn them off here/);
      expect(description).toMatch(/Do Not Disturb or notification settings/);
    });

    it("does not change or persist the notifications setting when the hint renders while it is " + (notifications ? "on" : "off"), async () => {
      const { settings, onChangeSettings, storedValue, writes } = await renderGeneral(notifications);
      expect(settings.notifications).toBe(notifications);
      expect(onChangeSettings).not.toHaveBeenCalled();
      expect(storedValue).toBe(notifications ? "1" : "0");
      expect(writes.filter((key) => key === NOTIFICATIONS_KEY)).toEqual([]);
    });
  }
});
