import { afterEach, expect, it, vi } from "vitest";
import { cycleChatArea } from "../src/renderer/src/chatAreaFocus.js";

afterEach(() => { vi.unstubAllGlobals(); });

function fixture({ sidebar = true, panel = true, modal = false, folded = false } = {}) {
  let active = "";
  function area(name: string, target = name) {
    return {
      closest: () => folded && name === "current row" ? {} : null,
      checkVisibility: () => true,
      focus: () => { active = name; },
      contains: () => active === name || active === target,
      querySelector: () => area(target),
    };
  }
  vi.stubGlobal("document", {
    get activeElement() { return area(active); },
    querySelector(selector: string) {
      if (selector.includes("dialog")) return modal ? {} : null;
      if (selector.includes(".app-sidebar")) return sidebar ? area("sidebar", "current row") : null;
      if (selector.includes(".transcript-zone")) return area("chat", "history");
      if (selector.includes(".composer")) return area("composer", "message");
      return null;
    },
    querySelectorAll: () => panel ? [area("panel")] : [],
  });
  return (options: Partial<KeyboardEvent> = {}) => {
    const event = { key: "F6", preventDefault: vi.fn(), stopPropagation: vi.fn(), ...options };
    cycleChatArea(event as KeyboardEvent);
    return { active, handled: event.preventDefault.mock.calls.length > 0 };
  };
}

it("cycles in both directions, including wraparound", () => {
  const press = fixture();
  const forward = ["current row", "history", "message", "panel"];
  for (const active of [...forward, forward[0]]) expect(press()).toEqual({ active, handled: true });
  for (const active of forward.reverse()) expect(press({ shiftKey: true }).active).toBe(active);
});

it("skips a hidden sidebar and closing panel", () => {
  const press = fixture({ sidebar: false, panel: false });
  expect(press({ shiftKey: true }).active).toBe("message");
  expect(press().active).toBe("history");
  expect(press().active).toBe("message");
});

it("leaves terminal Ctrl+F6, modified keys, composition and modal focus alone", () => {
  const press = fixture();
  for (const options of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { key: "Tab" },
    { isComposing: true }, { defaultPrevented: true }]) {
    expect(press(options)).toEqual({ active: "", handled: false });
  }
  expect(fixture({ modal: true })().handled).toBe(false);
});

it("keeps the sidebar reachable when its current row is inside a folded project", () => {
  const press = fixture({ folded: true });
  expect(press().active).toBe("sidebar");
  expect(press().active).toBe("history");
  expect(press({ shiftKey: true }).active).toBe("sidebar");
});
