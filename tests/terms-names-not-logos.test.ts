/**
 * Claude Code, Codex, Grok Build, Antigravity CLI and Gemini CLI are shown by their text names, never by the
 * Anthropic, OpenAI, Google or xAI logos, until each company gives written permission (product decision, 2026-11-26; provider
 * terms audit R3). Their slot gets Desktop's own plain mark.
 */
import { existsSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { AgentMark, AGENT_LOGOS, agentLogo, agentLabel } from "../src/renderer/src/components/AgentPicker.js";
import { AgentMark as TimelineMark } from "../src/renderer/src/components/timeline/ChildCard.js";
import { PluginIcon } from "../src/renderer/src/components/plugins/PluginIcon.js";
import { icons } from "../src/renderer/src/icons.js";

const COMPANY_AGENTS = ["claude-code", "codex", "grok", "antigravity", "gemini"] as const;
const asset = (path: string) => new URL(`../src/renderer/assets/${path}`, import.meta.url);

describe("company agents are shown by name, not by logo", () => {
  it.each(COMPANY_AGENTS)("draws no logo for %s, only Desktop's plain mark beside its name", agent => {
    expect(agentLogo(agent)).toBeUndefined();
    expect(Object.keys(AGENT_LOGOS)).not.toContain(agent);
    for (const html of [renderToStaticMarkup(createElement(AgentMark, { agent })),
      renderToStaticMarkup(createElement(AgentMark, { agent, large: true })),
      renderToStaticMarkup(createElement(TimelineMark, { kind: agent }))]) {
      expect(html).not.toContain("<img");
      expect(html).toContain("agent-logo-custom");
    }
    expect(agentLabel(agent).length).toBeGreaterThan(0);
  });

  it("keeps the open-source agents' own marks", () => {
    for (const agent of ["opencode", "hermes", "pi"]) {
      expect(agentLogo(agent)).toBeDefined();
      expect(renderToStaticMarkup(createElement(AgentMark, { agent: agent as "pi" }))).toContain("<img");
    }
  });

  it("ships none of the four companies' logo files, and no OpenAI mark on the Plugins page", () => {
    for (const file of ["agents/claude.png", "agents/codex.png", "agents/gemini.png", "agents/grok.png", "agents/antigravity.png", "plugin-openai.svg"]) {
      expect(existsSync(asset(file)), file).toBe(false);
    }
    expect("pluginOpenAi" in icons).toBe(false);
    const html = renderToStaticMarkup(createElement(PluginIcon, { kind: "openai", name: "OpenAI" }));
    expect(html).not.toMatch(/openai[^"]*\.svg/i);
  });
});
