import { afterEach, expect, it, vi } from "vitest";
import type { PublicJob } from "../src/renderer/src/components/market/PublicOpenJobs.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const job = (title: string, deadline_utc: string | null): PublicJob => ({
  pda: title, title, deadline_utc, reward_sol: "0.1", reward_usd: null, min_reputation: 3000,
});

afterEach(() => { vi.unstubAllGlobals(); });

it("sorts filtered jobs across pages and restores load order without another search", async () => {
  const early = "2033-05-18T09:00:00.000Z";
  const first = Object.freeze([
    job("Garden plan", null),
    job("Garden path", "2033-05-18T12:00:00.000Z"),
    job("Bakery sign", early),
    job("Garden wall", early),
    job("Garden shed", "unknown"),
    job("Garden beds", early),
  ]);
  const read = vi.fn().mockResolvedValueOnce({ ok: true, tasks: first, next_cursor: "more" })
    .mockResolvedValueOnce({ ok: true, tasks: [job("Garden gate", "2033-05-18T08:00:00.000Z")] });
  const dom = installMiniDom();
  dom.window.agenc = { marketPublicTasks: read };
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { PublicOpenJobs } = await import("../src/renderer/src/components/market/PublicOpenJobs.js");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const titles = () => dom.document.querySelectorAll(".market-open-job").map(row => row.querySelector("strong")!.textContent);
  try {
    await act(async () => root.render(createElement(PublicOpenJobs, { buying: [] })));
    expect(titles()).toEqual(first.map(task => task.title));
    expect(read).toHaveBeenCalledTimes(1);

    const filter = dom.document.querySelector('input[aria-label="Filter jobs by title"]')!;
    await act(async () => {
      filter.value = "garden";
      filter.dispatchEvent(new MiniEvent("input"));
    });
    const original = ["Garden plan", "Garden path", "Garden wall", "Garden shed", "Garden beds"];
    expect(titles()).toEqual(original);
    const toggle = buttonNamed(dom, "Soonest deadline first")!;
    expect(toggle).toBeDefined();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    toggle.focus();
    await act(async () => { toggle.dispatchEvent(new MiniEvent("click")); });
    expect(dom.document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    const sorted = ["Garden wall", "Garden beds", "Garden path", "Garden plan", "Garden shed"];
    expect(titles()).toEqual(sorted);
    expect(read).toHaveBeenCalledTimes(1);

    await act(async () => { buttonNamed(dom, "Show more jobs")!.dispatchEvent(new MiniEvent("click")); });
    expect(read).toHaveBeenLastCalledWith({ cursor: "more" });
    expect(titles()).toEqual(["Garden gate", ...sorted]);
    await act(async () => { toggle.dispatchEvent(new MiniEvent("click")); });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(filter.value).toBe("garden");
    expect(titles()).toEqual([...original, "Garden gate"]);
    expect(read).toHaveBeenCalledTimes(2);
  } finally { await act(async () => root.unmount()); }
});
