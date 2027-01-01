import { afterEach, expect, it, vi } from "vitest";
import { initialPage, rememberPage } from "./lastPage.js";

afterEach(() => vi.unstubAllGlobals());

it("restores only the three persistent pages and leaves the last chat alone", () => {
  const values = new Map([["agenc-desktop:last-chat", "chat"]]);
  vi.stubGlobal("window", { localStorage: {
    getItem: (key: string) => values.get(key),
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  } });
  for (const page of ["plugins", "routines", "market"] as const) {
    rememberPage(page);
    expect(initialPage()).toBe(page);
  }
  for (const page of ["settings", "messages", "main"] as const) {
    rememberPage("market");
    rememberPage(page);
    expect(initialPage()).toBe("main");
  }
  for (const bad of ["settings", "messages", "other"]) {
    values.set("agenc-desktop:view", bad);
    expect(initialPage()).toBe("main");
  }
  expect(values.get("agenc-desktop:last-chat")).toBe("chat");
});

it("starts on main and navigates when storage is disabled", () => {
  vi.stubGlobal("window", { get localStorage() { throw Error("blocked"); } });
  expect(initialPage()).toBe("main");
  expect(() => rememberPage("market")).not.toThrow();
});
