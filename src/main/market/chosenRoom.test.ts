import { expect, it } from "vitest";
import { namesChosenRoom } from "./chosenRoom.js";

const room = { jobRoom: true, mode: "sandboxed", readiness: { argv: ["self-test"] } };
const plain = { mode: "sandboxed", readiness: { argv: ["check"] } };

// A tester's Mac, 0.1.16 real test 2: on practice money, market_work list stayed
// refused after the room came and Take jobs went on, until the app restarted,
// because the start line named the setting only when the room was there at start.
it("names the live Take jobs setting for practice money with or without a room at start", () => {
  expect(namesChosenRoom("sandbox", plain, plain, false)).toBe(true);
  expect(namesChosenRoom("sandbox", room, room, false)).toBe(true);
  expect(namesChosenRoom("sandbox", { mode: "sandboxed" }, null, false)).toBe(false);
  expect(namesChosenRoom("sandbox", null, null, false)).toBe(false);
  expect(namesChosenRoom("sandbox", null, room, false)).toBe(true);
});

it("names it for real money only with a ready room that takes anyone's jobs", () => {
  expect(namesChosenRoom("mainnet", room, room, true)).toBe(true);
  expect(namesChosenRoom("mainnet", room, room, false)).toBe(false);
  expect(namesChosenRoom("mainnet", plain, plain, true)).toBe(false);
});
