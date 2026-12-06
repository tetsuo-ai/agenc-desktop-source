import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CrossProviderGroup } from "../src/renderer/src/components/SettingsView.js";
import { crossProviderReloadFailures } from "../src/main/daemonReload.js";
import {
  CROSS_PROVIDER_SLUGS,
  crossProviderAllowsMore,
  CROSS_PROVIDER_ALLOWED_KEY,
  CROSS_PROVIDER_AUTO_KEY,
  CROSS_PROVIDER_ENABLED_KEY,
  crossProviderChoices,
  loadCrossProviderSettings,
  parseAllowedProviders,
  saveCrossProviderSettings,
  settingsErrorText,
  stableProviderOrder,
  subAgentUnavailableReason,
} from "../src/renderer/src/crossProviderSettings.js";

function configAccess(values: Record<string, string> = {}) {
  const writes: [string, string][] = [];
  return {
    writes,
    configGet: vi.fn(async (key: string) => values[key] ?? ""),
    configSet: vi.fn(async (key: string, value: string) => { writes.push([key, value]); }),
  };
}

describe("cross-provider settings", () => {
  it("reads Core's pretty-printed allowlist and refuses text Core did not print as a list", () => {
    expect(parseAllowedProviders('[\n  "deepseek",\n  "openai"\n]')).toEqual(["deepseek", "openai"]);
    expect(parseAllowedProviders("")).toEqual([]);
    expect(parseAllowedProviders("not json")).toBeNull();
    expect(parseAllowedProviders('{"deepseek": true}')).toBeNull();
    expect(parseAllowedProviders('["deepseek", 7, "deepseek"]')).toEqual(["deepseek"]);
  });

  it("loads the switch and the list, and a failed read is an error, never off", async () => {
    const config = configAccess({ [CROSS_PROVIDER_ENABLED_KEY]: "true", [CROSS_PROVIDER_ALLOWED_KEY]: '["deepseek"]' });
    await expect(loadCrossProviderSettings(config)).resolves.toEqual({ enabled: true, allowed: ["deepseek"], auto: false });
    await expect(loadCrossProviderSettings(configAccess({
      [CROSS_PROVIDER_ENABLED_KEY]: "false", [CROSS_PROVIDER_ALLOWED_KEY]: "[]", [CROSS_PROVIDER_AUTO_KEY]: "true",
    }))).resolves.toEqual({ enabled: false, allowed: [], auto: true });
    await expect(loadCrossProviderSettings(configAccess({ [CROSS_PROVIDER_AUTO_KEY]: "sometimes" })))
      .rejects.toThrow("cannot read");
    const failing = configAccess();
    failing.configGet.mockRejectedValueOnce(new Error("agenc config get timed out"));
    await expect(loadCrossProviderSettings(failing)).rejects.toThrow("timed out");
    await expect(loadCrossProviderSettings(configAccess({ [CROSS_PROVIDER_ENABLED_KEY]: "maybe" })))
      .rejects.toThrow("cannot read");
  });

  it("writes only what changed, the list before the switch, and keeps names this build does not know", async () => {
    const previous = { enabled: false, allowed: ["together", "deepseek"] };
    const listOnly = configAccess();
    await saveCrossProviderSettings(listOnly, previous, { enabled: false, allowed: ["together", "deepseek", "openai"] });
    expect(listOnly.writes).toEqual([[CROSS_PROVIDER_ALLOWED_KEY, '["together","deepseek","openai"]']]);
    const switchOnly = configAccess();
    await saveCrossProviderSettings(switchOnly, previous, { ...previous, enabled: true });
    expect(switchOnly.writes).toEqual([[CROSS_PROVIDER_ENABLED_KEY, "true"]]);
    const both = configAccess();
    await saveCrossProviderSettings(both, previous, { enabled: true, allowed: ["together"] });
    expect(both.writes).toEqual([
      [CROSS_PROVIDER_ALLOWED_KEY, '["together"]'],
      [CROSS_PROVIDER_ENABLED_KEY, "true"],
    ]);
    // Automatic choice goes before the switch, so turning both on never runs with it off.
    const auto = configAccess();
    await saveCrossProviderSettings(auto, previous, { ...previous, enabled: true, auto: true });
    expect(auto.writes).toEqual([
      [CROSS_PROVIDER_AUTO_KEY, "true"],
      [CROSS_PROVIDER_ENABLED_KEY, "true"],
    ]);
  });

  it("offers usable built-in providers and every allowed one, including names it does not know", () => {
    const providers = [
      { provider: "grok", usable: true },
      { provider: "deepseek", usable: true },
      { provider: "openai", usable: false },
      { provider: "not-built-in", usable: true },
    ];
    expect(crossProviderChoices(providers, ["openai", "together"], ["grok", "openai", "deepseek"]))
      .toEqual(["grok", "openai", "deepseek", "together"]);
    expect(crossProviderChoices(null, [], ["grok"])).toEqual([]);
  });

  it("puts checked providers first once, then keeps rows in place", () => {
    const first = stableProviderOrder(undefined, ["mistral", "openai", "anthropic", "deepseek"], ["deepseek", "openai"]);
    expect(first).toEqual(["openai", "deepseek", "mistral", "anthropic"]);
    // Unchecking OpenAI does not move it; a newly connected provider joins at the end.
    expect(stableProviderOrder(first, ["mistral", "openai", "anthropic", "deepseek", "kimi"], ["deepseek"]))
      .toEqual(["openai", "deepseek", "mistral", "anthropic", "kimi"]);
  });

  it("names providers Core would refuse as sub-agent destinations", () => {
    expect(subAgentUnavailableReason("openai-compatible", {})).toMatch(/custom endpoint/);
    expect(subAgentUnavailableReason("ollama", { ollama: "http://127.0.0.1:11434" }))
      .toBe("Sub-agents use http://localhost:11434, but this server is set to http://127.0.0.1:11434.");
    expect(subAgentUnavailableReason("ollama", { ollama: "http://localhost:11434/" })).toBeUndefined();
    expect(subAgentUnavailableReason("lmstudio", {})).toBeUndefined();
    expect(subAgentUnavailableReason("deepseek", { deepseek: "https://proxy.example" })).toBeUndefined();
  });

  it("drops the IPC wrapper from error text", () => {
    expect(settingsErrorText(new Error("Error invoking remote method 'agenc:configSet': Error: agenc: invalid config")))
      .toBe("agenc: invalid config");
  });
});

describe("agents on other providers group", () => {
  const choices = ["mistral", "openai", "anthropic", "grok", "gemini", "meta", "deepseek", "kimi"];
  const render = (enabled: boolean, allowed: readonly string[]) => renderToStaticMarkup(createElement(CrossProviderGroup, {
    settings: { enabled, allowed },
    choices,
    saving: false,
    error: null,
    notice: null,
    providerName: (provider: string) => provider,
    unavailableReason: () => undefined,
    onChange: () => {},
  }));

  it("shows a one-line summary with the full description behind the help button", () => {
    const markup = render(true, ["openai"]);
    expect(markup).toContain("Sub-agents run on the providers you check, without asking.");
    expect(markup).toContain('role="tooltip"');
    expect(markup).toContain("makes at most 32 model calls");
    expect(markup).toMatch(/aria-label="What this setting does" aria-describedby="[^"]+"/);
  });

  it("shows four providers, checked ones first, and the rest behind Show more", () => {
    const markup = render(true, ["openai", "kimi"]);
    const visibleBlock = markup.slice(0, markup.indexOf('class="xp-reveal "', markup.indexOf("xp-reveal is-open") + 1));
    expect([...visibleBlock.matchAll(/aria-label="Use (\w+) for sub-agents"/g)].map((match) => match[1]))
      .toEqual(["openai", "kimi", "mistral", "anthropic"]);
    expect(markup).toContain("Show 4 more");
    expect(markup).toContain('aria-expanded="false"');
    // The hidden rows cannot take focus until the list opens.
    expect(markup).toMatch(/class="xp-reveal " inert="">/);
  });

  it("keeps the list closed and unfocusable while the switch is off", () => {
    const markup = render(false, ["deepseek"]);
    expect(markup).toMatch(/^.*class="xp-reveal " inert=""/s);
    expect(markup).not.toContain("xp-reveal is-open");
  });

  it("no longer offers the AgenC account's provider for sub-agents", () => {
    expect(CROSS_PROVIDER_SLUGS.has("agenc")).toBe(false);
  });

  it("offers automatic provider choice, off by default, as the first row of the list", () => {
    const off = render(true, ["deepseek"]);
    expect(off).toContain("Choose providers automatically");
    expect(off).toContain("Off: sub-agents use another provider only when your message names it.");
    expect(off).toMatch(/aria-label="Choose providers automatically" aria-checked="false"/);
    expect(off.indexOf("Choose providers automatically")).toBeLessThan(off.indexOf("Use deepseek for sub-agents"));
    const on = renderToStaticMarkup(createElement(CrossProviderGroup, {
      settings: { enabled: true, allowed: ["deepseek"], auto: true }, choices, saving: false, error: null, notice: null,
      providerName: (provider: string) => provider, unavailableReason: () => undefined, onChange: () => {},
    }));
    expect(on).toContain("The agent may pick a checked provider on its own.");
    expect(on).toMatch(/aria-label="Choose providers automatically" aria-checked="true"/);
  });
});

describe("reload results", () => {
  it("counts the sessions a daemon reload could not refresh", () => {
    expect(crossProviderReloadFailures({ reloaded: true })).toBe(0);
    expect(crossProviderReloadFailures(null)).toBe(0);
    expect(crossProviderReloadFailures({ crossProviderSettings: { failed: [{ sessionId: "a", reason: "x" }, { sessionId: "b", reason: "y" }] } })).toBe(2);
  });

  it("warns only about a change that allows more", () => {
    const on = { enabled: true, allowed: ["deepseek"] };
    expect(crossProviderAllowsMore({ enabled: false, allowed: ["deepseek"] }, on)).toBe(true);
    expect(crossProviderAllowsMore(on, { enabled: true, allowed: ["deepseek", "openai"] })).toBe(true);
    expect(crossProviderAllowsMore(on, { enabled: true, allowed: [] })).toBe(false);
    expect(crossProviderAllowsMore(on, { enabled: false, allowed: ["deepseek"] })).toBe(false);
    expect(crossProviderAllowsMore(on, { ...on, auto: true })).toBe(true);
    expect(crossProviderAllowsMore({ ...on, auto: true }, on)).toBe(false);
  });
});
