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
  const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(function(this: Socket) {
    queueMicrotask(() => this.emit("error", new Error("No route")));
    return this;
  });
  try {
    expect(await wayOut()).toBe("");
    expect(connect).toHaveBeenCalledTimes(2);
  } finally {
    connect.mockRestore();
  }
});

it("finds the IPv6 route when IPv4 has none, without sending a packet", async () => {
  const send = vi.spyOn(Socket.prototype, "send");
  const connect = vi.spyOn(Socket.prototype, "connect").mockImplementation(function(this: Socket, _port, host: unknown) {
    if (host === "2001:db8::1") {
      this.address = () => ({ family: "IPv6", address: "2001:db8::2", port: 9 });
      queueMicrotask(() => this.emit("connect"));
    } else queueMicrotask(() => this.emit("error", Error("No IPv4 route")));
    return this;
  });
  expect(await wayOut()).toBe("2001:db8::2");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});
