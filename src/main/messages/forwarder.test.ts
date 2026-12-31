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

// One listener survives both kinds of reconnect. Only the clock and the two
// ends of each pipe are under test control.
async function privateLine() {
  vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
  net.createServer.mockReturnValue(Object.assign(new EventEmitter(), {
    listen: (_port:number,_host:string,ready:()=>void)=>ready(), address:()=>({port:4321}), close:vi.fn(),
  }));
  const ways: ReturnType<typeof wire>[] = [];
  net.createConnection.mockImplementation(()=>{
    const next = wire();
    ways.push(next);
    next.receive.write(Buffer.from([5,2,1,0]));
    return next.socket;
  });
  const allowed = vi.fn(()=>true);
  const gate = await listen(target,"/private/test",allowed);
  const accept = net.createServer.mock.calls.at(-1)![0];
  const advance = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  const arc = async () => {
    const next = wire();
    accept(next.socket);
    next.receive.write(Buffer.concat([login,connect]));
    await advance();
    return next;
  };
  let client = await arc();
  const reply = async (bytes = success) => { ways.at(-1)!.receive.write(bytes); await advance(); };
  await reply();
  const out = async (text: string) => { client.receive.write(text); await advance(); };
  const back = async () => { ways.at(-1)!.receive.write("answer"); await advance(); };
  const sample = async (ms: number) => {
    await out("ask");
    await advance(ms);
    await back();
    await advance(5000);
  };
  const slow = async (ms = 800) => { for (let i=0;i<3;i++) await sample(ms); };
  const exchange = async () => {
    expect(gate.improve(true)).toBe(false);
    await advance();
    await reply();
    expect(gate.improve(true)).toBe(true);
    expect(client.socket.destroyed).toBe(true);
    client = await arc();
    expect(client.sent().subarray(4)).toEqual(success);
  };
  const reconnect = async () => {
    client.socket.destroy();
    await advance();
    client = await arc();
    await reply();
  };
  return {gate,ways,client,arc,reply,out,back,advance,sample,slow,exchange,reconnect,allowed};
}

it("counts the TLS start, skips overlap and keeps the smallest of the last five clean round trips",async()=>{
  const f = await privateLine();
  try {
    await f.sample(550);
    await f.out("first");
    await f.advance(3000);
    await f.out("second");
    await f.advance(800);
    await f.back();
    await f.out("pong");
    await f.advance(800);
    await f.back();
    await f.advance(5000);
    for (let i=0;i<4;i++) {
      await f.sample(800);
      f.gate.improve(true);
      await f.advance();
      expect(f.ways).toHaveLength(1);
    }
    await f.sample(551);
    await f.exchange();
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("never opens a second stream for a fast line or for only two slow samples",async()=>{
  const f = await privateLine();
  try {
    await f.sample(800);
    await f.sample(800);
    for (let i=0;i<8;i++) {
      f.gate.improve(true);
      await f.advance(600_000);
      expect(f.ways).toHaveLength(1);
      await f.sample(400);
    }
    await f.reconnect();
    await f.slow();
    await f.exchange();
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("waits for the whole new reply, the last line's answer, five seconds of quiet and an idle inbox",async()=>{
  const f = await privateLine();
  try {
    await f.slow();
    expect(f.gate.improve(false)).toBe(false);
    await f.advance(30_000);
    expect(f.ways).toHaveLength(1);
    f.gate.improve(true);
    await f.advance();
    expect(f.ways).toHaveLength(2);
    const [old, spare] = f.ways;
    expect(spare.sent().subarray(-connect.length)).toEqual(connect);
    for (const i of [5,38]) expect(spare.sent().subarray(i,i+32)).not.toEqual(old.sent().subarray(i,i+32));
    await f.reply(success.subarray(0,9));
    expect(f.gate.improve(true)).toBe(false);
    await f.out("last line");
    await f.reply(success.subarray(9));
    await f.advance(5000);
    expect(f.gate.improve(true)).toBe(false);
    old.receive.write("receipt");
    await f.advance();
    await f.advance(4999);
    expect(f.gate.improve(true)).toBe(false);
    await f.advance(1);
    expect(f.gate.improve(false)).toBe(false);
    expect(f.client.socket.destroyed).toBe(false);
    expect(f.gate.improve(true)).toBe(true);
    await f.advance();
    expect(old.socket.destroyed).toBe(true);
    expect(old.sent().subarray(70+connect.length).toString()).toBe("askaskasklast line");
    expect(spare.sent().length).toBe(70+connect.length);
    const next = await f.arc(), other = await f.arc();
    expect(next.sent().subarray(4)).toEqual(success);
    expect(other.sent().length).toBe(4);
    expect(f.ways).toHaveLength(3);
    next.receive.write("new TLS");
    await f.advance();
    expect(spare.sent().subarray(70+connect.length).toString()).toBe("new TLS");
    expect(f.ways[2].sent().length).toBe(70+connect.length);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it.each(["timeout","end","old ends","disconnect","close","fast again","busy","early data"])("leaves no spare before the change on %s",async why=>{
  const f = await privateLine();
  try {
    await f.slow();
    f.gate.improve(true);
    await f.advance();
    const [old, spare] = f.ways;
    expect(f.ways).toHaveLength(2);
    if (why === "timeout") {
      await f.reply(success.subarray(0,9));
      await f.advance(19_999);
      expect(spare.socket.destroyed).toBe(false);
      await f.advance(1);
    } else {
      await f.reply();
      if (why === "busy") {
        expect(f.gate.improve(false)).toBe(false);
        await f.advance(15_000);
      }
      if (why === "early data") spare.receive.write("unexpected");
      if (why === "end") spare.receive.end();
      if (why === "old ends") old.socket.destroy();
      if (why === "disconnect") f.gate.disconnect();
      if (why === "close") f.gate.close();
      if (why === "fast again") {
        await f.out("quick");
        await f.advance(400);
        old.receive.write("in");
      }
      await f.advance();
    }
    expect(f.gate.improve(true)).toBe(false);
    await f.advance();
    expect(spare.socket.destroyed).toBe(true);
    expect(f.client.socket.destroyed).toBe(["old ends","disconnect","close"].includes(why));
    expect(f.ways).toHaveLength(2);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it.each(["late","ended","stopped","no session"])("uses firstReply when ARC returns and the waiting stream is %s",async why=>{
  const f = await privateLine();
  try {
    await f.slow();
    f.gate.improve(true);
    await f.advance();
    await f.reply();
    expect(f.gate.improve(true)).toBe(true);
    const spare = f.ways[1];
    if (why === "late") {
      await f.advance(2999);
      expect(spare.socket.destroyed).toBe(false);
      await f.advance(1);
    }
    if (why === "ended") spare.receive.end();
    if (why === "stopped") f.gate.disconnect();
    if (why === "no session") f.allowed.mockReturnValue(false);
    await f.advance();
    const next = await f.arc();
    expect(spare.socket.destroyed).toBe(true);
    expect(next.sent().length).toBe(4);
    await f.advance(7000);
    expect(f.ways).toHaveLength(4);
    await f.reply();
    expect(next.sent().subarray(4)).toEqual(success);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("leaves a replacement that did not improve alone even when the rolling minimum changes",async()=>{
  const f = await privateLine();
  try {
    await f.slow();
    await f.exchange();
    await f.slow(810);
    f.gate.improve(true);
    await f.slow(710);
    await f.advance(3_600_000);
    f.gate.improve(true);
    await f.advance();
    expect(f.ways).toHaveLength(2);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("keeps the first ten minutes and the hourly limit across ordinary reconnects",async()=>{
  const f = await privateLine();
  try {
    await f.slow();
    await f.exchange();
    await f.slow(700);
    const second = performance.now();
    await f.exchange();
    await f.reconnect();
    await f.slow();
    for (const time of [599_999,600_000,second+3_599_999]) {
      await f.advance(time-performance.now());
      expect(f.gate.improve(true)).toBe(false);
      await f.advance();
      expect(f.ways).toHaveLength(4);
    }
    await f.advance(1);
    await f.exchange();
    await f.reconnect();
    await f.slow();
    expect(f.gate.improve(true)).toBe(false);
    await f.advance();
    expect(f.ways).toHaveLength(6);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("does not cut the old line if the spare cannot even open",async()=>{
  const f = await privateLine();
  try {
    await f.slow();
    net.createConnection.mockImplementationOnce(()=>{throw Error("unavailable");});
    expect(f.gate.improve(true)).toBe(false);
    await f.out("still here");
    expect(f.ways[0].sent().subarray(-10).toString()).toBe("still here");
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("checks the hourly allowance again when the spare crosses the ten-minute mark",async()=>{
  const f = await privateLine();
  try {
    await f.slow();
    await f.exchange();
    await f.slow(700);
    await f.advance(599_000-performance.now());
    f.gate.improve(true);
    await f.advance();
    expect(f.ways).toHaveLength(3);
    await f.advance(1000);
    await f.reply();
    expect(f.gate.improve(true)).toBe(false);
    expect(f.ways[2].socket.destroyed).toBe(true);
    expect(f.ways[1].socket.destroyed).toBe(false);
  } finally { f.gate.close(); vi.useRealTimers(); }
});

it("drops the retry on Lock during the second after a refusal", async () => {
  try {
    const { client, attempts, advance } = await stalled();
    attempts[0].receive.write(Buffer.from([5,4,0,1]));
    await advance(0);
    expect(attempts[0].socket.destroyed).toBe(true);
    expect(client.socket.destroyed).toBe(false);
    client.socket.destroy();
    await advance(0);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
