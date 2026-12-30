import { Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { expect, it, vi } from "vitest";
import { wayOut } from "./wayOut.js";

it("names the address of this computer on the way to another one, or nothing without a way",async()=>{
  expect(await wayOut("127.0.0.1")).toBe("127.0.0.1");
  const own = Object.values(networkInterfaces()).flatMap(list=>(list ?? []).map(i=>i.address));
  expect(["",...own]).toContain(await wayOut());
});

it("returns an empty address on a route lookup error", async () => {
  // A broadcast address can have a route on macOS. Trigger the error directly.
  const connect = vi.spyOn(Socket.prototype, "connect").mockImplementationOnce(function(this: Socket) {
    queueMicrotask(() => this.emit("error", new Error("No route")));
    return this;
  });
  try {
    expect(await wayOut()).toBe("");
    expect(connect).toHaveBeenCalledOnce();
  } finally {
    connect.mockRestore();
  }
});
