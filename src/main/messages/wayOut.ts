import { createSocket } from "node:dgram";

// The address of this computer on its way to the internet, "" without one.
// Connecting a datagram socket only looks up the route. It sends nothing, and
// both destinations are reserved for documentation.
export async function wayOut(to?: string): Promise<string> {
  if (to) return route(to);
  return await route("192.0.2.1") || route("2001:db8::1");
}

function route(to: string): Promise<string> {
  return new Promise<string>(resolve => {
    const socket = createSocket(to.includes(":") ? "udp6" : "udp4");
    const end = (address: string) => { socket.close(); resolve(address); };
    socket.once("error",()=>end(""));
    socket.once("connect",()=>end(socket.address().address));
    socket.connect(9,to);
  }).catch(() => "");
}
