import { expect, it, vi } from "vitest";
import { recalledMessage } from "./sentHistory.js";

it("walks backward and forward, skips blank entries and ends at an empty draft", () => {
  const read = vi.fn(() => ["first", " ", "last"]);
  const last = recalledMessage("ArrowUp", "", null, read)!;
  expect(last.messages[last.index]).toBe("last");
  const first = recalledMessage("ArrowUp", "last", last, read)!;
  expect(first.messages[first.index]).toBe("first");
  expect(recalledMessage("ArrowUp", "first", first, read)).toEqual(first);
  expect(recalledMessage("ArrowDown", "first", first, read)).toEqual(last);
  const empty = recalledMessage("ArrowDown", "last", last, read)!;
  expect(empty.index).toBe(empty.messages.length);
  expect(read).toHaveBeenCalledOnce();
});
it("leaves typed drafts, edits and empty histories alone", () => {
  const read = () => ["sample"];
  const last = recalledMessage("ArrowUp", "", null, read);
  expect(recalledMessage("ArrowDown", "edited", last, read)).toBeNull();
  expect(recalledMessage("ArrowUp", "sample", null, read)).toBeNull();
  expect(recalledMessage("ArrowDown", "", null, read)).toBeNull();
  expect(recalledMessage("ArrowUp", "", null, () => [])).toBeNull();
});
