import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

// Actual Core socket framing, dispatcher and durable RoutineService. Execution
// is an explicit deterministic fixture; no provider, native build or auth flows.
const source = process.env.AGENC_CORE_SOURCE;
const root = process.env.AGENC_ROUTINES_TEST_ROOT;
if (!source || !root || process.env.AGENC_HOME !== join(root, "home")) throw new Error("An explicit Core source checkout and isolated profile are required.");
globalThis.fetch = async () => { throw new Error("Network calls are forbidden in this contract fixture."); };
register(new URL("./mcp-source-loader.mjs", import.meta.url));
const load = file => import(pathToFileURL(join(source, "runtime/src", file)).href);
const [{ RoutineService }, { AgenCDaemonJsonRpcDispatcher }, { AgenCUnixSocketServer }] = await Promise.all([
  load("routines/service.ts"), load("app-server/daemon-dispatcher.ts"), load("app-server/transport/unix-socket.ts"),
]);
let finish;
const routines = new RoutineService({ home: join(root, "home"), executor: {
  async execute(_routine, run, context) {
    context.bind({ agentId: `agent_${run.id}`, sessionId: `session_${run.id}`, coreRunId: `core_${run.id}` });
    return new Promise(resolve => {
      finish = (status = "completed") => resolve(status);
      context.signal.addEventListener("abort", () => resolve("cancelled"), { once: true });
    });
  },
} });
routines.start();
const cookie = (await readFile(join(root, "cookie"), "utf8")).trim();
const dispatcher = new AgenCDaemonJsonRpcDispatcher({
  // Routine lifecycle uses the injected executor. No agent/account subsystem is
  // instantiated or exposed by this test server.
  agentManager: {}, routines,
  initializeAuthenticator: params => params.authCookie === cookie,
});
const connections = new Map();
const server = new AgenCUnixSocketServer({
  socketPath: join(root, "daemon.sock"), allowRuntimeNativePeerCredentialBuild: false,
  onMessage: async (message, context) => {
    let connection = connections.get(context.connectionId);
    if (!connection) {
      connection = dispatcher.createConnection({ sendNotification: event => context.send(event) });
      connections.set(context.connectionId, connection);
    }
    await context.send(await connection.dispatch(message));
  },
  onConnectionClosed: id => {
    const connection = connections.get(id);
    connections.delete(id);
    if (connection) void dispatcher.closeConnection(connection);
  },
});
await server.listen();
process.stdout.write("ROUTINES_FIXTURE_READY\n");
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  await routines.close(); await server.close(); await dispatcher.close();
  process.exit(0);
}
createInterface({ input: process.stdin }).on("line", line => {
  if (line === "finish") finish?.();
  else if (line === "fail") finish?.("failed");
  else if (line === "close") void close();
});
process.on("SIGTERM", () => { void close(); });
