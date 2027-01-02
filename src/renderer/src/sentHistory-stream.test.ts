import { expect, it, vi } from "vitest";
import { recalledMessage } from "./sentHistory.js";

it("keeps a walk stable as new messages arrive and reads them on the next walk", () => {
  const inbox = ["", "  first  ", "\t", "last", "\n"];
  const read = vi.fn(() => inbox);
  const last = recalledMessage("ArrowUp", "", null, read)!;
  expect(last).toEqual({ messages: ["  first  ", "last"], index: 1 });

  inbox.push("new arrival");
  const first = recalledMessage("ArrowUp", "last", last, read)!;
  expect(first.messages[first.index]).toBe("  first  ");
  expect(recalledMessage("ArrowUp", "  first  ", first, read)).toEqual(first);
  const back = recalledMessage("ArrowDown", "  first  ", first, read)!;
  expect(back).toEqual(last);
  const empty = recalledMessage("ArrowDown", "last", back, read)!;
  expect(empty.index).toBe(2);
  expect(empty.messages[empty.index]).toBeUndefined();
  expect(recalledMessage("ArrowDown", "", empty, read)).toBeNull();
  expect(read).toHaveBeenCalledOnce();

  const fresh = recalledMessage("ArrowUp", "", empty, read)!;
  expect(fresh.messages[fresh.index]).toBe("new arrival");
  expect(recalledMessage("ArrowUp", "edited draft", fresh, read)).toBeNull();
  expect(recalledMessage("ArrowDown", "edited draft", fresh, read)).toBeNull();
  expect(read).toHaveBeenCalledTimes(2);
});
