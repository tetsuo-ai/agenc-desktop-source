import { createSocket } from "node:dgram";

// The address of this computer on its way to the internet, "" without one.
// Connecting a datagram socket only looks up the route. It sends nothing, and
// 192.0.2.1 is reserved for documentation and belongs to nobody.
export function wayOut(to = "192.0.2.1"): Promise<string> {
  return new Promise(resolve => {
    const socket = createSocket("udp4");
    const end = (address: string) => { socket.close(); resolve(address); };
    socket.once("error",()=>end(""));
    socket.once("connect",()=>end(socket.address().address));
    socket.connect(9,to);
  });
}
