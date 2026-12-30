import { Duplex, PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { forward, listen } from "./forwarder.js";

const net = vi.hoisted(()=>({createServer:vi.fn(), createConnection:vi.fn()}));
vi.mock("node:net",()=>net);
const target = { name:"a".repeat(56)+".onion", port:6697 };
const connect = Buffer.concat([Buffer.from([5,1,0,3,62]),Buffer.from(target.name), Buffer.from([26,41])]);
const login = Buffer.from([5,1,2,1,1,97,1,98]);

function wire() {
  const receive = new PassThrough(), send = new PassThrough();
  const socket = Duplex.from({readable: receive,writable:send});
  const data: Buffer[] = [];
  send.on("data", chunk => data.push(chunk));
  return { receive, socket, sent: () => Buffer.concat(data) };
}

it.each(["port","name","case","IPv4","IPv6","BIND","UDP","resolve","reserved","version","method","auth","trailing"])(
  "closes a rejected %s request before touching Tor", async wrong => {
    const client = wire();
    const upstream = vi.fn(() => wire().socket);
    const closed = new Promise(resolve => client.socket.once("close",resolve));
    forward(client.socket,target,upstream);
    const bytes = Buffer.concat([login,connect]);
    const changes: Record<string,[number,number]> = {
      port:[bytes.length-1,40], name:[14,98], case:[15,65], IPv4:[11,1], IPv6:[11,4],
      BIND:[9,2], UDP:[9,3], resolve:[9,240], reserved:[10,1], version:[8,4], method:[2,1], auth:[3,0],
    };
    if (wrong === "trailing") client.receive.write(Buffer.concat([bytes,connect]));
    else { const [i,v] = changes[wrong]; bytes[i]=v; client.receive.write(bytes); }
    await closed;
    expect(upstream).not.toHaveBeenCalled();
  });

it("accepts fragmented ARC logins, chooses fresh Tor credentials and relays the one fixed connection", async () => {
  const credentials = new Set<string>();
  for (const greeting of [login,Buffer.from([5,1,0])]) {
    const client = wire(), tor = wire();
    forward(client.socket,target,()=>tor.socket);
    for (const b of Buffer.concat([greeting,connect])) {
      client.receive.write(Buffer.from([b]));
      await new Promise(resolve=>setImmediate(resolve));
    }
    await vi.waitFor(()=>expect(tor.sent()).toEqual(Buffer.from([5,1,2])));
    tor.receive.write(Buffer.from([5,2]));
    await vi.waitFor(()=>expect(tor.sent().length).toBeGreaterThan(35));
    credentials.add(tor.sent().subarray(3).toString("hex"));
    tor.receive.write(Buffer.from([1,0]));
    await vi.waitFor(()=>expect(tor.sent().subarray(-connect.length)).toEqual(connect));
    const reply = Buffer.from([5,0,0,1,0,0,0,0,0,0]);
    tor.receive.write(reply);
    await vi.waitFor(()=>expect(client.sent().subarray(-10)).toEqual(reply));
    client.receive.write(Buffer.from("tls"));
    await vi.waitFor(()=>expect(tor.sent().subarray(-3).toString()).toBe("tls"));
    client.socket.destroy();
    await new Promise(resolve => tor.socket.once("close",resolve));
  }
  expect(credentials.size).toBe(2);
});

const success = Buffer.from([5,0,0,1,0,0,0,0,0,0]);

// No wall clock or network. A SOCKS refusal, a silent service and an
// interrupted stream are distinct points in the lifetime of a single call.
async function stalled() {
  vi.useFakeTimers({ toFake:["setTimeout","clearTimeout","performance"] });
  const client = wire();
  const attempts: ReturnType<typeof wire>[] = [];
  const open = () => {
    const next = wire();
    attempts.push(next);
    next.receive.write(Buffer.from([5,2,1,0]));
    return next.socket;
  };
  void forward(client.socket,target,open);
  client.receive.write(Buffer.concat([login,connect]));
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  await advance(0);
  return { client, attempts, advance };
}

it("asks again beside a silent request, each time with another login, and ends all of them after a minute", async () => {
  const identities = new Set<string>();
  try {
    const { client, attempts, advance } = await stalled();
    for (const [wait, open] of [[6999,1],[1,2],[7000,3],[7000,4],[38_999,4]]) {
      await advance(wait);
      expect(attempts).toHaveLength(open);
      expect(client.socket.destroyed || attempts.some(a => a.socket.destroyed)).toBe(false);
    }
    await advance(1);
    expect(client.socket.destroyed && attempts.every(a => a.socket.destroyed)).toBe(true);
    await advance(120_000);
    expect(attempts).toHaveLength(4);
    for (const attempt of attempts) {
      expect(attempt.sent().length).toBe(3+67+connect.length);
      expect(attempt.sent().subarray(-connect.length)).toEqual(connect);
      identities.add(attempt.sent().subarray(5, 37).toString());
    }
    expect(identities.size).toBe(4);
    expect(client.sent()).toEqual(Buffer.from([5,2,1,0]));
  } finally { vi.useRealTimers(); }
});

it("takes the first whole answer, closes the other requests and sends them nothing", async () => {
  const { client, attempts, advance } = await stalled();
  try {
    await advance(14_000);
    expect(attempts).toHaveLength(3);
    attempts[0].receive.write(success.subarray(0,9));
    await advance(0);
    attempts[1].receive.write(success);
    await advance(0);
    expect(attempts.map(a => a.socket.destroyed)).toEqual([true,false,true]);
    expect(client.sent()).toEqual(Buffer.concat([Buffer.from([5,2,1,0]), success]));
    client.receive.write(Buffer.from("tls"));
    attempts[1].receive.write(Buffer.from("server"));
    await advance(120_000);
    expect(attempts).toHaveLength(3);
    expect(attempts.map(a => a.sent().subarray(3+67+connect.length).toString())).toEqual(["","tls",""]);
    expect(client.sent().subarray(-6).toString()).toBe("server");
    attempts[1].socket.destroy();
    await advance(120_000);
    expect(client.socket.destroyed).toBe(true);
    expect(attempts).toHaveLength(3);
  } finally { client.socket.destroy(); vi.useRealTimers(); }
});

it("asks again a second after a refusal, four times at most, and stops when ARC has gone", async () => {
  try {
    const refusal = Buffer.from([5,4,0,1,0,0,0,0,0,0]);
    const { client, attempts, advance } = await stalled();
    for (let n = 0; n < 4; n++) {
      expect(attempts).toHaveLength(n + 1);
      expect(client.socket.destroyed).toBe(false);
      attempts[n].receive.write(refusal);
      await advance(0);
      await advance(999);
      expect(attempts).toHaveLength(n + 1);
      await advance(1);
    }
    expect(client.socket.destroyed).toBe(true);
    expect(client.sent()).toEqual(Buffer.from([5,2,1,0]));

    // A refusal beside another open request changes nothing for that one.
    const second = await stalled();
    await second.advance(7000);
    second.attempts[0].receive.write(refusal);
    await second.advance(0);
    await second.advance(6999);
    expect(second.attempts.map(a => a.socket.destroyed)).toEqual([true,false]);
    second.attempts[1].receive.write(refusal);
    await second.advance(0);
    second.client.receive.end();
    await second.advance(120_000);
    expect(second.client.socket.destroyed).toBe(true);
    expect(second.attempts).toHaveLength(2);
  } finally { vi.useRealTimers(); }
});

it("closes after 15 seconds without a server byte and never repeats client bytes", async () => {
  const { client, attempts, advance } = await stalled();
  try {
    await advance(25_000);
    attempts[0].receive.write(success);
    await advance(0);
    client.receive.write(Buffer.from("once"));
    await advance(14_999);
    expect(client.socket.destroyed).toBe(false);
    expect(attempts[0].sent().subarray(-4).toString()).toBe("once");
    await advance(1);
    expect(client.socket.destroyed).toBe(true);
    expect(attempts[0].socket.destroyed).toBe(true);
    await advance(120_000);
    expect(attempts).toHaveLength(4);
    expect(attempts.slice(1).every(a => a.socket.destroyed && a.sent().length === 3+67+connect.length)).toBe(true);
  } finally { client.socket.destroy(); vi.useRealTimers(); }
});

it("requires the whole CONNECT reply and preserves the first server byte even in the same packet", async () => {
  const { client, attempts, advance } = await stalled();
  try {
    attempts[0].receive.write(success.subarray(0,4));
    await advance(0);
    expect(client.sent()).toEqual(Buffer.from([5,2,1,0]));
    attempts[0].receive.write(Buffer.concat([success.subarray(4), Buffer.from([22])]));
    await advance(125_000);
    expect(client.socket.destroyed).toBe(false);
    expect(client.sent()).toEqual(Buffer.concat([Buffer.from([5,2,1,0]), success, Buffer.from([22])]));
    attempts[0].socket.destroy();
    await advance(125_000);
    expect(client.socket.destroyed).toBe(true);
    expect(attempts).toHaveLength(1);
  } finally { client.socket.destroy(); vi.useRealTimers(); }
});

it.each(["client","tor"] as const)("absorbs repeated %s errors before and after the streams start", async side=>{
  try {
    for (const piping of [false,true]) {
      const {client,attempts,advance} = await stalled();
      const tor = attempts[0];
      if (piping) {
        tor.receive.write(Buffer.concat([success, Buffer.from("data")]));
        await advance(0);
        expect(client.sent().subarray(-4).toString()).toBe("data");
      }
      const socket = side === "client" ? client.socket : tor.socket;
      socket.emit("error",Error("stream"));
      await advance(0);
      expect(tor.socket.destroyed).toBe(true);
      // Tor may still answer another request. A stream that carried data is over.
      expect(client.socket.destroyed).toBe(side === "client" || piping);
      client.socket.destroy();
      await advance(120_000);
      expect(attempts).toHaveLength(1);
      expect(()=>socket.emit("error",Error("late write"))).not.toThrow();
    }
  } finally { vi.useRealTimers(); }
});

it("limits incomplete logins, and closes a pair when ARC ends while Tor is silent", async()=>{
  const {client,attempts,advance} = await stalled();
  try {
    const pending = wire(), open = vi.fn();
    void forward(pending.socket,target,open);
    pending.receive.write(Buffer.from([5,255,...Array(255).fill(2),1,255,...Array(255).fill(1),255]));
    await advance(9999);
    expect(pending.socket.destroyed).toBe(false);
    await advance(1);
    expect(pending.socket.destroyed).toBe(true);
    expect(open).not.toHaveBeenCalled();
    client.receive.end();
    await advance(0);
    expect(attempts[0].socket.destroyed).toBe(true);
  } finally { client.socket.destroy(); vi.useRealTimers(); }
});

it("refuses a second request in a later packet while CONNECT is outstanding", async()=>{
  const {client,attempts,advance} = await stalled();
  try {
    client.receive.write(connect);
    await advance(0);
    expect(client.socket.destroyed && attempts[0].socket.destroyed).toBe(true);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].sent().length).toBe(3+67+connect.length);
  } finally { client.socket.destroy(); vi.useRealTimers(); }
});

it("admits only 32 clients on loopback, replacing the oldest incomplete greeting and never an active connection", async()=>{
  const server = Object.assign(new EventEmitter(),{
    listen:vi.fn((_port:number,_host:string,ready:()=>void)=>ready()),
    address:()=>({port:4321}),close:vi.fn(),
  });
  const upstream: ReturnType<typeof wire>[] = [];
  net.createServer.mockReturnValue(server);
  net.createConnection.mockImplementation(()=>{
    const next = wire();
    upstream.push(next);
    return next.socket;
  });
  const gate = await listen(target,"/private/test");
  const accept = net.createServer.mock.calls[0][0];
  const next = (complete:boolean) => {
    const client = wire();
    accept(client.socket);
    client.receive.write(complete ? Buffer.concat([login,connect]) : Buffer.from([5]));
    return client;
  };
  const clients = Array.from({length:32},(_,i)=>next(i!==1 && i!==2));
  const settle = ()=>new Promise(resolve=>setImmediate(resolve));
  try {
    expect(server.listen).toHaveBeenCalledWith(0,"127.0.0.1",expect.any(Function));
    expect(gate.port).toBe(4321);
    await settle();
    expect(upstream.length).toBe(30);
    for (const i of [1,2]) {
      clients.push(next(true));
      await settle();
      expect(clients[i].socket.destroyed).toBe(true);
      expect(clients.filter(c=>!c.socket.destroyed)).toHaveLength(32);
      expect(clients[0].socket.destroyed).toBe(false);
    }
    // A native cap would drop the helper before the eviction callback.
    expect(server).not.toHaveProperty("maxConnections",32);
    const extra = next(true);
    await settle();
    expect(extra.socket.destroyed).toBe(true);
    expect(net.createConnection).toHaveBeenCalledTimes(32);
    expect(net.createConnection.mock.calls.every(([path])=>path==="/private/test")).toBe(true);
    gate.disconnect();
    await settle();
    expect([...clients,...upstream].every(c=>c.socket.destroyed)).toBe(true);
    const resumed = next(true);
    await settle();
    expect(resumed.socket.destroyed).toBe(false);
    // Only what comes back from the relays counts as a sign of life, not what this computer sends.
    const before = gate.heard(), relay = upstream.at(-1)!;
    const clock = vi.spyOn(performance,"now").mockReturnValue(before+50_000);
    try {
      relay.receive.write(Buffer.concat([Buffer.from([5,2,1,0]),success]));
      await settle();
      resumed.receive.write("out");
      await settle();
      expect(relay.sent().subarray(-3).toString()).toBe("out");
      expect(gate.heard()).toBe(before);
      // It waits for an answer from the first of these on.
      expect(gate.asked()).toBe(before+50_000);
      clock.mockReturnValue(before+55_000);
      resumed.receive.write("more");
      await settle();
      expect(gate.asked()).toBe(before+50_000);
      relay.receive.write("in");
      await settle();
      expect(resumed.sent().subarray(-2).toString()).toBe("in");
      expect(gate.heard()).toBe(before+55_000);
      expect(gate.asked()).toBeUndefined();
      // What leaves right after a question of the server is the answer to it.
      clock.mockReturnValue(before+57_000);
      resumed.receive.write("pong");
      await settle();
      expect(gate.asked()).toBeUndefined();
      clock.mockReturnValue(before+57_001);
      resumed.receive.write("ask");
      await settle();
      expect(gate.asked()).toBe(before+57_001);
      gate.disconnect();
      expect(gate.asked()).toBeUndefined();
    } finally { clock.mockRestore(); }
    gate.close();
    expect(resumed.socket.destroyed).toBe(true);
    expect(next(false).socket.destroyed).toBe(true);
  } finally { gate.close(); }
});

it("closes a late listener after a bind error and absorbs further server errors",async()=>{
  let ready!: ()=>void;
  const server = Object.assign(new EventEmitter(),{
    listen:(_port:number,_host:string,callback:()=>void)=>{ ready = callback; },
    address:()=>({port:4321}),close:vi.fn(),
  });
  net.createServer.mockReturnValue(server);
  const started = listen(target,"/private/test");
  server.emit("error",Error("listen failed"));
  await expect(started).rejects.toThrow("listen failed");
  ready();
  server.emit("error",Error("late"));
  expect(server.close).toHaveBeenCalledOnce();
});
