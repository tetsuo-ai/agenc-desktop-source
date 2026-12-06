import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const sessionMenu = readFileSync(
  new URL(
    "../src/renderer/src/components/SessionMenu.tsx",
    import.meta.url,
  ),
  "utf8",
);
const projectMenu = readFileSync(
  new URL(
    "../src/renderer/src/components/ProjectMenu.tsx",
    import.meta.url,
  ),
  "utf8",
);
const actionIcons = readFileSync(
  new URL(
    "../src/renderer/src/components/ActionIcons.tsx",
    import.meta.url,
  ),
  "utf8",
);
const styles = readFileSync(
  new URL("../src/renderer/styles.css", import.meta.url),
  "utf8",
);

function declarations(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = styles.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing ${selector} rule`).not.toBeNull();
  return match![1]!;
}

describe("session actions menu visual system", () => {
  it("keeps the compact treatment scoped away from project menus", () => {
    expect(sessionMenu).toContain(
      'className="session-menu session-actions-menu"',
    );
    expect(projectMenu).toContain('className="session-menu project-menu"');
    expect(projectMenu).not.toContain("session-actions-menu");
  });

  it("uses a compact elevated surface instead of card geometry", () => {
    const surface = declarations(".session-menu.session-actions-menu");

    expect(surface).toMatch(/min-width:\s*220px/);
    expect(surface).toMatch(/border:\s*0\.5px solid/);
    expect(surface).toMatch(/border-radius:\s*var\(--radius-compact\)/);
    expect(surface).toMatch(/background:\s*rgba\(255, 255, 255, 0\.94\)/);
    expect(surface).toMatch(/backdrop-filter:\s*blur\(8px\)/);
    expect(surface).toMatch(/max-height:\s*calc\(100vh - 16px\)/);
    expect(surface).not.toMatch(/var\(--radius-surface\)/);
  });

  it("keeps every row, label and icon visually dense", () => {
    const row = declarations(
      ".session-menu.session-actions-menu .session-menu-action",
    );
    const icon = declarations(
      ".session-menu.session-actions-menu .session-menu-action > svg",
    );
    const separator = declarations(
      ".session-menu.session-actions-menu .session-menu-separator",
    );

    expect(row).toMatch(/min-height:\s*28px/);
    expect(row).toMatch(/padding:\s*5px 8px/);
    expect(row).toMatch(/gap:\s*8px/);
    expect(row).toMatch(/border-radius:\s*var\(--radius-micro\)/);
    expect(row).toMatch(/font-size:\s*12px/);
    expect(row).toMatch(/font-weight:\s*450/);
    expect(row).toMatch(/line-height:\s*16px/);
    expect(icon).toMatch(/width:\s*14px/);
    expect(icon).toMatch(/height:\s*14px/);
    expect(separator).toMatch(/margin:\s*4px 6px/);
  });

  it("uses complete, consistently aligned iconography", () => {
    for (const icon of [
      "PinIcon",
      "PencilIcon",
      "FolderArrowIcon",
      "MoveUpIcon",
      "MoveDownIcon",
      "GroupIcon",
      "BranchIcon",
      "ArchiveIcon",
      "TrashIcon",
    ]) {
      expect(sessionMenu).toContain(`<${icon}`);
    }

    expect(actionIcons).toContain("export function MoveUpIcon");
    expect(actionIcons).toContain("export function MoveDownIcon");
    expect(sessionMenu).not.toContain("session-menu-indent");
  });

  it("defines intentional neutral palettes for light and dark modes", () => {
    expect(styles).toMatch(
      /\.session-menu\.session-actions-menu\s*\{[^}]*color:\s*#303238/s,
    );
    expect(styles).toMatch(
      /html\.theme-dark \.session-menu\.session-actions-menu\s*\{[^}]*background:\s*rgba\(32, 33, 38, 0\.94\)[^}]*color:\s*#f2f3f7/s,
    );
    expect(styles).toMatch(
      /\.session-menu\.session-actions-menu \.session-menu-action\.danger\s*\{[^}]*color:\s*#c9363e/s,
    );
  });
});
