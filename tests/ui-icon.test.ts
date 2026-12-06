import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { icons } from "../src/renderer/src/icons.js";
import { UiIcon } from "../src/renderer/src/components/UiIcon.js";
import * as Actions from "../src/renderer/src/components/ActionIcons.js";
import { ChatNavigationControls } from "../src/renderer/src/components/ChatNavigationControls.js";

describe("trusted design asset icons", () => {
  it.each(["archive", "computer", "chevron", "document", "share", "clock", "comment", "settings", "menu", "help", "wrench", "zsh", "link", "aiSearch", "image", "voice", "send"] as const)("reuses the bundled %s asset as a decorative 16px alpha mask", name => {
    const markup = renderToStaticMarkup(createElement(UiIcon, { src: icons[name] }));
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('width:16px;height:16px;');
    expect(markup).toContain('mask-image:url(');
    expect(markup).not.toContain('<img');
    expect(markup).not.toContain('role="img"');
  });
  it.each(["https://untrusted.invalid/icon.svg", "file:///secret.svg", "javascript:alert(1)", "data:image/svg+xml,<svg onload='alert(1)'/>", icons.pluginFigma, icons.cardIot])("rejects external, arbitrary and colored/brand assets", src => {
    expect(renderToStaticMarkup(createElement(UiIcon, { src }))).toBe("");
  });
  it("supports explicit accessible names without duplicating control labels", () => {
    const markup = renderToStaticMarkup(createElement(UiIcon, { src: icons.settings, label: "Preferences", className: "test-icon", size: 20 }));
    expect(markup).toContain('class="ui-icon test-icon"');
    expect(markup).toContain('data-ui-icon="settings"');
    expect(markup).toContain('role="img" aria-label="Preferences"');
    expect(markup).not.toContain('aria-hidden');
    expect(markup).toContain('width:20px;height:20px');
  });
  it.each([[Number.NaN, 16], [Infinity, 16], [-5, 8], [500, 64]])("bounds invalid dimensions %s", (size, expected) => {
    expect(renderToStaticMarkup(createElement(UiIcon, { src: icons.settings, size }))).toContain(`width:${expected}px;height:${expected}px`);
  });
});

describe("shared action and navigation glyphs", () => {
  it.each(Object.entries(Actions))("gives %s explicit geometry and decorative semantics", (_name, Icon) => {
    const markup = renderToStaticMarkup(createElement(Icon));
    expect(markup).toContain('class="ui-icon-svg"');
    expect(markup).toContain('data-ui-icon=');
    expect(markup).toContain('width="16" height="16"');
    expect(markup).toContain('aria-hidden="true" focusable="false"');
    const strokes = [...markup.matchAll(/stroke-width="([\d.]+)"/g)].map(match => match[1]);
    expect(strokes.every(stroke => stroke === "1.4")).toBe(true);
  });
  it("retains distinct filled/unfilled pin paths without introducing strokes", () => {
    const empty = renderToStaticMarkup(createElement(Actions.PinIcon));
    const filled = renderToStaticMarkup(createElement(Actions.PinIcon, { filled: true }));
    expect(empty).toContain('data-ui-icon="pin"');
    expect(filled).toContain('data-ui-icon="pin-filled"');
    expect(empty).not.toEqual(filled);
    expect(empty + filled).not.toContain('stroke=');
  });
  it("retains accessible back/forward buttons and a disabled forward action", () => {
    const markup = renderToStaticMarkup(createElement(ChatNavigationControls, { canGoBack: true, canGoForward: false, onGoBack: () => {}, onGoForward: () => {} }));
    expect(markup).toContain('aria-label="Go back"');
    expect(markup).toContain('aria-label="Go forward" disabled=""');
    expect(markup).toContain('data-ui-icon="arrow-back"');
    expect(markup).toContain('data-ui-icon="arrow-forward"');
    expect(markup.match(/stroke-width="1.4"/g)).toHaveLength(2);
  });
});
