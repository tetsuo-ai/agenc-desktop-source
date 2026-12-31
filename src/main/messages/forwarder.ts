import { randomBytes } from "node:crypto";
import { createConnection, createServer, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import type { Onion } from "./route.js";

export const PRIVATE_CONNECT_MS = 120_000;
// One bad relay can hold a request for a minute, and signing up or deleting an account asks only
// once. So ask again beside the first request, on circuits of its own, and take the first answer.
const ATTEMPT_MS = 60_000, WAYS = 4, NEXT_WAY_MS = 7000, AFTER_REFUSAL_MS = 1000;
// Whatever ARC sends gets an answer. Only its own answer to a question of the server gets none, and that leaves at once.
const OWN_ANSWER_MS = 2000;
const SLOW_MS = 550, QUIET_MS = 5000, PREPARE_MS = 20_000, RETURN_MS = 3000;

type Stream = { tor: Duplex; reply: Buffer; previous?: number };
type Handoff = {
  take(): Stream | undefined;
  connected(stream: Stream, request: Buffer): void;
};

// Read exactly one bounded field. A socket may split a field or deliver
// several at once. No part of the untrusted handshake is piped into Tor.
function read(socket: Duplex, size: number): Promise<Buffer> {
  return new Promise((resolve,reject) => {
    function cleanup() {
      socket.off("readable", consume);
      socket.off("close", closed);
      socket.off("end", closed);
    }
    function closed() { cleanup(); reject(); }
    function consume() {
      if (socket.destroyed || socket.readableEnded) return closed();
      const bytes = socket.read(size);
      if (bytes === null) return;
      cleanup();
      if (bytes.length === size) resolve(bytes);
      else reject();
    }
    socket.on("readable", consume).once("close", closed).once("end", closed);
    consume();
  });
}

// Read the whole SOCKS reply before giving ARC a TLS stream.
async function connect(tor: Duplex, request: Buffer) {
  tor.write(Buffer.from([5,1,2]));
  if (!(await read(tor,2)).equals(Buffer.from([5,2]))) return;
  const fresh = () => Buffer.from(randomBytes(16).toString("hex"));
  tor.write(Buffer.concat([Buffer.from([1,32]),fresh(),Buffer.from([32]),fresh()]));
  if (!(await read(tor,2)).equals(Buffer.from([1,0]))) return;
  tor.write(request);
  const header = await read(tor,4);
  if (header[0] !== 5 || header[1] !== 0 || header[2] !== 0) return;
  const type = header[3];
  const length = type === 3 ? await read(tor,1) : Buffer.alloc(0);
  const size = type === 1 ? 4 : type === 4 ? 16 : length[0];
  if (!size) return;
  return Buffer.concat([header, length, await read(tor,size+2)]);
}

// Nothing of ARC reaches any of these streams before one of them has its whole reply. The others
// close then, so TLS starts once and no byte goes out twice.
function firstReply(ways: Set<Duplex>, open: () => Duplex, request: Buffer, client: Duplex) {
  let left = WAYS, next: NodeJS.Timeout | undefined;
  return new Promise<Stream | undefined>(resolve => {
    const closed = () => finish();
    const finish = (won?: Stream) => {
      client.off("close", closed);
      left = 0;
      clearTimeout(next);
      for (const tor of ways) if (tor !== won?.tor) { ways.delete(tor); tor.destroy(); }
      resolve(won);
    };
    const begin = () => {
      if (client.destroyed) return finish();
      left--;
      const tor = open();
      ways.add(tor);
      const lost = () => {
        if (!ways.delete(tor)) return;
        tor.destroy();
        if (client.destroyed || (!ways.size && !left)) return finish();
        if (!ways.size) { clearTimeout(next); next = setTimeout(begin, AFTER_REFUSAL_MS); }
      };
      tor.on("error", lost).once("close", lost);
      connect(tor, request).then(reply => reply && ways.has(tor) && !tor.destroyed ? finish({ tor, reply }) : lost(), lost);
      clearTimeout(next);
      if (left) next = setTimeout(begin, NEXT_WAY_MS);
    };
    // Between attempts there may be no Tor stream left to signal shutdown.
    client.once("close", closed);
    begin();
  });
}

export async function forward(client: Duplex, target: Onion, open: () => Duplex, handoff?: Handoff) {
  const ways = new Set<Duplex>();
  const close = () => { clearTimeout(timer); client.destroy(); for (const tor of ways) tor.destroy(); };
  let timer = setTimeout(close,10_000);
  // An outstanding write can fail after an earlier read error or close.
  client.on("error",close).once("close",close).once("end",close);
  try {
    const [version,n] = await read(client,2);
    if (version !== 5 || !n) return close();
    const methods = await read(client,n);
    if (methods.includes(2)) {
      client.write(Buffer.from([5,2]));
      const [auth,length] = await read(client,2);
      if (auth !== 1 || !length) return close();
      const password = (await read(client,length+1))[length];
      if (!password) return close();
      await read(client,password);
      client.write(Buffer.from([1,0]));
    } else if (methods.includes(0)) client.write(Buffer.from([5,0]));
    else return close();

    // CONNECT, domain address only. Compare bytes, without case folding,
    // resolving names or interpreting a second SOCKS request.
    const head = Buffer.from([5,1,0,3,target.name.length]);
    if (!(await read(client,5)).equals(head)) return close();
    const destination = Buffer.concat([Buffer.from(target.name), Buffer.from([target.port >> 8,target.port & 255])]);
    if (!(await read(client,destination.length)).equals(destination) || client.readableLength || client.destroyed)
      return close();

    clearTimeout(timer);
    // ARC gets one stream per attempt and decides when to reconnect.
    // Never replay TLS or an application request on another connection.
    timer = setTimeout(close, ATTEMPT_MS);
    // ARC waits for CONNECT before starting TLS. While waiting, detect a
    // disconnect and reject another request even if it arrives separately.
    client.once("data", close).resume();
    const request = Buffer.concat([head, destination]);
    // Only a new, checked CONNECT can take the spare. From here on this
    // pair owns the stream, including its first-byte deadline and cleanup.
    const won = handoff?.take() ?? await firstReply(ways, open, request, client);
    if (!won || client.destroyed || won.tor.destroyed) return close();
    const { tor, reply } = won;
    ways.add(tor);
    tor.on("error", close).once("close", close);
    clearTimeout(timer);
    timer = setTimeout(close, 15_000);
    client.pause().off("data",close);
    client.write(reply);
    tor.once("data", () => clearTimeout(timer));
    handoff?.connected(won,request);
    tor.pipe(client);
    client.pipe(tor);
  } catch { close(); }
}

// A second write before any reply makes the timing ambiguous. Even a
// possible pong counts as traffic for the decision to close the line.
function measure(client: Duplex, {tor, previous}: Stream, request: Buffer) {
  const samples: number[] = [];
  let last = -Infinity, outgoing = false, start: number | undefined;
  let keep = false;
  client.on("data",()=>{
    const now = performance.now();
    start = !outgoing && now-last > OWN_ANSWER_MS ? now : undefined;
    outgoing = true;
    last = now;
  });
  tor.on("data",()=>{
    last = performance.now();
    if (start !== undefined) {
      samples.push(last-start);
      if (samples.length > 5) samples.shift();
      if (samples.length === 3 && previous !== undefined && Math.min(...samples) >= previous) keep = true;
    }
    start = undefined;
    outgoing = false;
  });
  return {
    client, tor, request, tried:false,
    speed: () => !keep && samples.length >= 3 ? Math.min(...samples) : 0,
    quiet: () => !outgoing && performance.now()-last >= QUIET_MS &&
      !client.readableLength && !client.writableLength && !tor.readableLength && !tor.writableLength,
  };
}

export function listen(target: Onion, socket: string, allowed = () => true) {
  // A native maxConnections limit would drop ARC before this callback.
  // Never evict a checked CONNECT. Give up the oldest incomplete greeting.
  const clients = new Set<Socket>(), greeting = new Set<Socket>();
  let closed = false, heard = performance.now(), asked: number | undefined;
  let line: ReturnType<typeof measure> | undefined;
  let first: number | undefined, changes = 0, lastChange = -Infinity;
  let spare: { tor: Duplex; reply?: Buffer; previous?: number; timer: NodeJS.Timeout } | undefined;
  const cancel = () => {
    if (!spare) return;
    const {tor,timer} = spare;
    spare = undefined;
    clearTimeout(timer);
    tor.destroy();
  };
  const prepare = (request: Buffer) => {
    let tor: Socket;
    try { tor = createConnection(socket); } catch { return; }
    const lost = () => { if (spare?.tor === tor) cancel(); };
    spare = { tor, timer:setTimeout(lost,PREPARE_MS) };
    tor.on("error",lost).once("close",lost).once("end",lost);
    connect(tor,request).then(reply=>{
      if (!reply || spare?.tor !== tor || tor.destroyed || tor.readableLength) return lost();
      clearTimeout(spare.timer);
      spare.reply = reply;
      // Do not keep a waiting server indefinitely. Before TLS it has
      // nothing to say, and a FIN must be noticed even with no reader.
      spare.timer = setTimeout(lost,15_000);
      tor.once("data",lost).resume();
    },lost);
  };
  const gone = (tor: Duplex) => tor.destroyed || tor.readableEnded || tor.writableEnded;
  const take = () => {
    if (spare?.previous === undefined || !spare.reply) return;
    const {tor,reply,previous,timer} = spare;
    if (!allowed() || gone(tor) || tor.readableLength) {
      cancel();
      return;
    }
    clearTimeout(timer);
    spare = undefined;
    return {tor,reply,previous};
  };
  // Called on the existing network check. A normal reconnect replaces
  // the samples but does not start a new ten-minute allowance.
  const improve = (idle: boolean) => {
    if (!line || first === undefined || closed) return false;
    const now = performance.now(), speed = line.speed();
    const limited = now-first < 600_000 ? changes >= 2 : now-lastChange < 3_600_000;
    if (limited || speed <= SLOW_MS || clients.size !== 1 || gone(line.client) || gone(line.tor) || !allowed()) {
      cancel();
      return false;
    }
    if (!spare) {
      // A call or agent turn can outlast the spare. Save the one attempt.
      if (line.tried || !idle) return false;
      line.tried = true;
      prepare(line.request);
      return false;
    }
    if (!spare.reply || !idle || asked !== undefined || !line.quiet()) return false;
    if (gone(spare.tor) || spare.tor.readableLength) { cancel(); return false; }
    clearTimeout(spare.timer);
    spare.previous = speed;
    spare.timer = setTimeout(cancel,RETURN_MS);
    changes++;
    lastChange = now;
    line.client.destroy();
    line = undefined;
    return true;
  };
  const server = createServer(client => {
    if (closed || clients.size >= 32) {
      const oldest = greeting.values().next().value;
      if (closed || !oldest) {
        client.on("error",()=>{});
        client.destroy();
        return;
      }
      clients.delete(oldest);
      greeting.delete(oldest);
      oldest.destroy();
    }
    greeting.add(client);
    clients.add(client);
    client.once("close", () => {
      clients.delete(client);
      greeting.delete(client);
      if (line?.client === client) { line = undefined; cancel(); }
    });
    void forward(client,target,()=>createConnection(socket),{
      take() { greeting.delete(client); return take(); },
      connected(stream,request) {
        first ??= performance.now();
        if (line) cancel();
        line = measure(client,stream,request);
        stream.tor.on("data", () => { heard = performance.now(); asked = undefined; });
        client.on("data", () => {
          const now = performance.now();
          if (now-heard > OWN_ANSWER_MS) asked ??= now;
        });
      },
    });
  });
  const disconnect = () => {
    line = undefined;
    cancel();
    asked = undefined;
    for (const client of clients) client.destroy();
    clients.clear();
    greeting.clear();
  };
  const close = () => {
    if (closed) return;
    closed = true;
    server.close();
    disconnect();
  };
  const gate = { improve, cancel, close, disconnect, heard: () => heard, asked: () => asked };
  return new Promise<typeof gate & { port:number }>((resolve,reject) => {
    let failed = false;
    server.on("error",error=>{ failed = true; reject(error); });
    server.listen(0,"127.0.0.1",() => {
      if (failed) return close();
      const bound = server.address();
      if (!bound || typeof bound === "string") { close(); return reject(); }
      resolve({ port:bound.port, ...gate });
    });
  });
}
