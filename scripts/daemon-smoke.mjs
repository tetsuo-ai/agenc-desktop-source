/**
 * Headless integration check against the real AgenC daemon.
 *
 * Verifies the exact path the Electron main process uses — SDK connect()
 * (cookie handshake + initialize), session.create/attach, transcript,
 * snapshot usage, session.list — without sending any prompt, so no
 * provider tokens are spent.
 *
 * Run: npm run smoke   (or: node scripts/daemon-smoke.mjs)
 */

import {
  connect,
  resolveAgencHome,
  resolveDaemonSocketPath,
} from "../vendor/agenc-sdk.mjs";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";

const failures = [];
const check = (name, ok, detail = "") => {
  const mark = ok ? "✓" : "✗";
  console.log(`${mark} ${name}${detail.length > 0 ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(name);
};

const client = await connect({
  autostart: true,
  clientName: "agenc-desktop-smoke",
  onPermissionRequest: () => ({ behavior: "deny", reason: "smoke test" }),
  onElicitationRequest: () => null,
});

try {
  check("connected to daemon", true, resolveDaemonSocketPath(process.env));

  const ping = await client.request("health.ping");
  check("health.ping", ping.ok === true, new Date(ping.now).toISOString());

  const ready = await client.request("health.ready");
  check(
    "health.ready",
    ready.ready === true,
    `uptime ${Math.round(ready.uptimeMs / 1000)}s`,
  );

  const list = await client.request("session.list", { limit: 5 });
  check(
    "session.list",
    Array.isArray(list.sessions),
    `${list.sessions.length} recent session(s)`,
  );

  const agents = await client.listAgents({});
  check(
    "agent.list",
    Array.isArray(agents.agents),
    `${agents.agents.length} background agent(s)`,
  );

  // Same path the desktop app uses: agent.create (deferred first turn, so
  // no provider tokens are spent) → attach → session-bound RPCs. The cwd
  // must not contain the daemon's sandbox helper (workspace-write policy).
  const cwd = mkdtempSync(`${tmpdir()}/agenc-smoke-`);
  const agent = await client.spawnAgent({
    objective: "Interactive session",
    cwd,
    deferInitialTurn: true,
  });
  let sessionId = agent.sessionId;
  for (let attempt = 0; attempt < 4 && sessionId === undefined; attempt += 1) {
    const attached = await client.attachAgent(agent.agentId);
    sessionId = attached.attach.sessionIds[0];
    if (sessionId === undefined) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  check(
    "agent.create exposed a session",
    typeof sessionId === "string",
    `agent ${agent.agentId.slice(0, 12)} · session ${String(sessionId).slice(0, 12)}`,
  );

  const session = await client.resumeSession(sessionId);
  check("session.attach", session.sessionId === sessionId);

  const transcript = await session.transcript();
  check(
    "session.transcript",
    Array.isArray(transcript.messages),
    `${transcript.messages.length} message(s)`,
  );

  const snapshot = await session.snapshot();
  check(
    "session.snapshot",
    typeof snapshot.tokenUsage.totalTokens === "number",
    `totalTokens=${snapshot.tokenUsage.totalTokens}`,
  );

  const terminated = await client.request("session.terminate", {
    sessionId,
    reason: "agenc-desktop smoke test",
  });
  check("session.terminate", terminated.terminated === true);

  const stopped = await client.stopAgent(agent.agentId, "smoke test");
  check("agent.stop", stopped.stopped === true);

  console.log(`\nAGENC_HOME: ${resolveAgencHome(process.env)}`);
} finally {
  await client.close();
}

if (failures.length > 0) {
  console.error(`\nFAILED: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nall daemon smoke checks passed");
