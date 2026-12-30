import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Composer } from "../src/renderer/src/components/Composer.js";
import { COMPOSER_MODES } from "../src/renderer/src/components/composerModes.js";

describe("composer runtime Plan indicator", () => {
  it("shows the exact Add Plan icon beside the independent bypass chip", () => {
    const plan = COMPOSER_MODES.find((mode) => mode.key === "plan");
    expect(plan).toBeDefined();

    const icon = renderToStaticMarkup(
      createElement(Fragment, null, plan?.icon),
    );
    const markup = renderToStaticMarkup(
      createElement(Composer, {
        running: true,
        disabled: false,
        // The local Add request can still be present in the parent on the
        // render where runtime takes authority. It must not create a second
        // indicator or remain the source of the displayed chip.
        modes: ["plan"],
        runtimeModes: ["plan"],
        chips: {
          modelLabel: "5.6 terra",
          modelOptions: [],
          onPickModel: () => {},
          permissionLabel: "bypass",
          permissionValue: "bypassPermissions",
          permissionOptions: [],
          onPickPermission: () => {},
        },
        onSend: () => true,
        onStop: () => {},
      }),
    );

    expect(markup).toContain('aria-label="Plan mode, active in agent"');
    expect(markup).toContain(icon);
    expect(markup.split(icon)).toHaveLength(2);
    expect(markup).toContain("bypass");
    expect(markup).not.toContain("Plan mode: click to remove");
  });
});

it("keeps the model picker and removes file and CLI controls in a Messages-only connected chat", () => {
  const markup = renderToStaticMarkup(createElement(Composer, {
    running: false, disabled: false, onSend: () => true, onStop: () => {},
    outsideControls: { lead: "Open in Claude Code", trail: "Sonnet" },
    messagesOnly: true, note: { text:"Messages only", detail:"Messages and public Market only." },
  }));
  expect(markup).toContain("Messages only");
  expect(markup).toContain("Sonnet");
  expect(markup).not.toContain('aria-label="Add"');
  expect(markup).not.toContain("Open in Claude Code");
});
