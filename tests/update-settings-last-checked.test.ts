import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { UpdateSettings } from "../src/renderer/src/components/UpdateSettings.js";

function render(checkedAt: string | null) {
  const action = vi.fn();
  const html = renderToStaticMarkup(createElement(UpdateSettings, {
    state: { revision: 1, status: "current", currentVersion: "0.1.30", availableVersion: null,
      releaseNotes: null, releaseDate: null, checkedAt, progress: null, message: null,
      canCheck: true, canDownload: false, canInstall: false },
    busy: null, error: null, appVersion: "0.1.30", hasActiveWork: false,
    onCheck: action, onDownload: action, onInstall: action,
  }));
  expect(action).not.toHaveBeenCalled();
  expect(html).toContain("v0.1.30");
  expect(html).toContain("up to date");
  expect(html).toContain("Check for updates");
  return html;
}

it("shows the last local check time and keeps the same tooltip", () => {
  const timestamp = "2026-06-10T09:08:07+02:00";
  const local = new Date(timestamp).toLocaleString();
  const html = render(timestamp);
  expect(html).toContain(`title="Last checked ${local}"`);
  expect(html).toContain(`Last checked <time dateTime="2026-06-10T07:08:07.000Z">${local}</time>`);
});

it.each([null, "not a date"])("omits the line and tooltip for %s", checkedAt => {
  expect(render(checkedAt)).not.toMatch(/Last checked|<time|Invalid Date/);
});
