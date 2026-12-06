import { standinKey } from "../../../../../tests/fixtures/room-acp/standin-key.mjs";
import { monotonicMs } from "../claimClock.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { checkCapture, extractCapture } from "../../../../../tests/fixtures/room-acp/capture.mjs";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { loadRoomAssets, readyRoomHost } from "../room.js";
import { runRoomAgent } from "../connected/run.js";
import { acpPins } from "./images.js";
import { vertexModelUrl } from "./businessGrant.js";
import { acpFirstCallPrices, acpProfiles, isGoogleAgent, object } from "./profiles.js";

// The local model accepts no more than 32,768 input tokens. This cap belongs only to the stand-in.
vi.mock("./googleLimits.js", async (original) => ({...(await original<typeof import("./googleLimits.js")>()), googleLimits:{input:32768,output:65536}}));
const transport = vi.hoisted(() => ({ send: vi.fn<typeof fetch>(), trace: [] as unknown[], id: "", permissionMs: 0 }));
vi.mock("../connected/upstream.js", () => ({ providerFetch: transport.send }));
vi.mock("../connected/channel.js", async (original) => {
  const base = await original<typeof import("../connected/channel.js")>();
  return {
    ...base,
    openModelChannel: ((dir, handle, stop) =>
      base.openModelChannel(
        dir,
        async (v) => {
          const record = object(v) ? v : {};
          const msg = object(record.message) ? record.message : {};
          if (transport.permissionMs && msg.method === "session/request_permission" && object(msg.params) &&
              object(msg.params.toolCall) && object(msg.params.toolCall.rawInput)) {
            msg.params.toolCall.rawInput.timeout = transport.permissionMs;
          }
          const result = await handle(v);
          transport.trace.push({
            type: record.acp,
            method: msg.method,
            id: msg.id,
            error: object(msg.error) ? msg.error.code : undefined,
            path: record.path,
            status: object(result) ? result.status : undefined,
          });
          return result;
        },
        stop,
      )) satisfies typeof base.openModelChannel,
  };
});

const evidence = process.env.AGENC_ACP_CAPTURE;
const image = process.env.AGENC_ACP_NATIVE;
vi.mock("../room.js", async (original) => {
  const base = await original<typeof import("../room.js")>();
  return {
    ...base,
    runInRoom: (async (...args) => {
      const result = await base.runInRoom(...args);
      if (args[5] === "acp-export" && (result.failure || result.timedOut || result.exitCode !== 0))
        transport.trace.push({
          export: true,
          code: result.exitCode,
          timedOut: result.timedOut,
          failure: result.failure,
          ms: result.ms,
        });
      if (evidence && args[1].startsWith("acp-job ") && result.exitCode === 0) {
        const dir = join(evidence, transport.id);
        await mkdir(dir, { recursive: true });
        extractCapture(args[0].dir, join(dir, "guest.json.z"));
      }
      return result;
    }) satisfies typeof base.runInRoom,
  };
});
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
// On a Mac the room runs in vfkit: AGENC_VFKIT names the pinned vfkit.
const macHost = () => readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
// Native startup and the optional exporter share this synthetic claim deadline.
const jobSeconds = 180;
it.skipIf(!image || evidence || process.platform !== "linux")(
  "allows only the pinned process to own the gateway socket",
  () => {
    const guest = join(process.cwd(), "src/main/market/jobRoom/guest/acp/toolroom.py");
    const test = join(process.cwd(), "tests/fixtures/room-acp/gateway-peer.py");
    execFileSync(
      "bwrap",
      [
        "--unshare-net",
        "--unshare-pid",
        "--die-with-parent",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--ro-bind",
        guest,
        "/toolroom.py",
        "--ro-bind",
        test,
        "/check.py",
        "/usr/bin/python3",
        "-IB",
        "/check.py",
      ],
      { timeout: 10000 },
    );
  },
);
for (const id of Object.keys(acpProfiles) as AcpRoomAgent[]) {
  it.skipIf(!image)(
    id + " completes a native ACP turn inside the VM",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "native-acp-"));
      const token = standinKey();
      const answer = "Welcome to the neighbourhood, new friend!";
      const profile = acpProfiles[id];
      const minimum = Math.ceil(acpFirstCallPrices[id].baseTicks / 100_000_000);
      const business = id === "antigravity-business";
      const grant = business
        ? "vertex." +
          Buffer.from(
            JSON.stringify({ project: "fake-test-project", access: token, expires: Date.now() + 300000 }),
          ).toString("base64url")
        : token;
      const url = business ? vertexModelUrl("fake-test-project") + ":generateContent" : profile.url;
      transport.id = id;
      transport.trace.length = 0;
      const calls: string[] = [];
      transport.send.mockImplementation(async (input, init) => {
        const route = String(input);
        const google = isGoogleAgent(id);
        const headers = new Headers(init?.headers);
        expect(headers.get(google && !business ? "x-goog-api-key" : "authorization")).toBe(
          google && !business ? token : "Bearer " + token,
        );
        expect(init?.redirect).toBe("error");
        calls.push(route);
        expect(route).toBe(url);
        const promptBytes = Buffer.byteLength(String(init?.body));
        if (google && promptBytes > 32768) return Response.json({}, {status:413});
        return Response.json(
          google
            ? {
                candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: answer }] } }],
                usageMetadata: { promptTokenCount: promptBytes, candidatesTokenCount: 10, totalTokenCount: promptBytes + 10 },
              }
            : {
                choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }],
                usage: {
                  prompt_tokens: 150,
                  completion_tokens: 10,
                  total_tokens: 160,
                  cost_in_usd_ticks: 3600000,
                },
              },
        );
      });
      try {
        const pin = evidence
          ? JSON.parse(await readFile(join(image!, "manifest.json"), "utf8"))
          : acpPins[arch];
        const assets = await loadRoomAssets(image!, arch, pin);
        const r = await runRoomAgent(
          {
            agencCommand: "room-agent",
            assetsDir: image!,
            roomDir: join(root, "room"),
            env: {},
            seconds: jobSeconds,
            roomAgent: { id, token: grant },
            request: "Write a friendly greeting.",
            payCents: minimum,
            claimSpend: roomClaim(root, minimum, minimum, id),
            outboxDir: null,
            filesPrefix: null,
            log: () => {},
          },
          grant,
          await macHost(),
          assets,
          monotonicMs() + jobSeconds * 1000,
        );
        expect(r, JSON.stringify({ r, trace: transport.trace.slice(-20) })).toMatchObject({
          ok: true,
          answer,
        });
        expect(calls.filter(called => called === url)).toHaveLength(1);
        if (evidence) {
          const dir = join(evidence, id);
          checkCapture(await readFile(join(dir, "guest.json.z")), dir, id, token, answer);
        }
        expect(await readdir(join(root, "room"))).toEqual([]);
      } finally {
        transport.permissionMs = 0;
        await rm(root, { recursive: true, force: true });
      }
    },
    (jobSeconds + 20) * 1000,
  );
}

const commandCases = [
  ...(["grok", "opencode", "hermes", "antigravity"] as const).map((id) => ({ id, stop: null })),
  { id: "grok" as const, stop: "short approval" },
  { id: "antigravity" as const, stop: "exit" },
  { id: "antigravity" as const, stop: "timeout" },
];
for (const { id, stop } of commandCases) {
  it.skipIf(!image || !!evidence)(
    stop
      ? "reaps the " + id + " command cgroup on " + stop
      : id + " writes a delivery file with the allowed room command",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "acp-outbox-"));
      const token = standinKey();
      const profile = acpProfiles[id];
      const minimum = Math.ceil(2 * acpFirstCallPrices[id].baseTicks / 100_000_000);
      let proposed = false;
      transport.permissionMs = stop === "short approval" ? 1000 : 0;
      const answer = "Your note is ready.";
      const marker = "1002 private grouped";
      const command = [
        "mkdir -p /work/outbox",
        "net=private; if python3 -I -c 'import socket,sys; s=socket.socket(); s.settimeout(.25); sys.exit(0 if s.connect_ex((\"127.0.0.1\",18321)) == 0 else 1)'; then net=shared; fi",
        "group=ungrouped; if grep -Eq '0::/[a-f0-9]{32}$' /proc/self/cgroup; then group=grouped; fi",
        'printf \'%s %s %s\' "$(id -u)" "$net" "$group" > /work/outbox/note.txt',
        ...(stop === "short approval" ? ["sleep 2 && touch /work/outbox/late.txt"] : []),
        ...(stop === "exit" ? ["(sleep 1 && touch /work/outbox/late.txt) &"] : []),
        ...(stop === "timeout" ? ["(sleep 5 && touch /work/outbox/late.txt) & sleep 7"] : []),
      ].join("; ");
      const requests: unknown[] = [];
      transport.trace.length = 0;
      transport.send.mockImplementation(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(String(url)).toBe(profile.url);
        if (id === "antigravity") {
          const promptBytes = Buffer.byteLength(String(init?.body));
          if (promptBytes > 32768) return Response.json({}, {status:413});
          const cmd = command;
          if (proposed) await new Promise((resolve) => setTimeout(resolve, 1200));
          const offer = !proposed && !!body.tools;
          proposed ||= offer;
          requests.push({
            offer,
            parts: body.contents.map((m: { parts: object[] }) => m.parts.map((p) => Object.keys(p))),
          });
          const part = offer
            ? {
                functionCall: { name: "run_command", args: { CommandLine: cmd } },
                thoughtSignature: "c3RhbmQtaW4=",
              }
            : { text: answer };
          return Response.json({
            candidates: [{ finishReason: "STOP", content: { role: "model", parts: [part] } }],
            usageMetadata: { promptTokenCount: promptBytes, candidatesTokenCount: 10, totalTokenCount: promptBytes + 10 },
          });
        }
        if (proposed) await new Promise((resolve) => setTimeout(resolve, 1200));
        const tool = body.tools?.[0]?.function?.name;
        const used = [...body.messages].reverse().find((m: { role: string }) => m.role === "tool");
        requests.push({ tool, output: used?.content?.slice(0, 450) });
        const message =
          !proposed && tool
            ? {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "provider-owned",
                    type: "function",
                    function: {
                      name: tool,
                      arguments: JSON.stringify({
                        command: command,
                      }),
                    },
                  },
                ],
              }
            : { role: "assistant", content: answer };
        proposed ||= !!message.tool_calls;
        return Response.json({
          choices: [{ finish_reason: message.tool_calls ? "tool_calls" : "stop", message }],
          usage: { prompt_tokens: 150, completion_tokens: 10, total_tokens: 160, cost_in_usd_ticks: 3600000 },
        });
      });
      try {
        const out = join(root, "out");
        await mkdir(out);
        const r = await runRoomAgent(
          {
            agencCommand: "room-agent",
            assetsDir: image!,
            roomDir: join(root, "room"),
            env: {},
            seconds: jobSeconds,
            roomAgent: { id, token },
            request: "Create note.txt in the outbox, then explain the delivery.",
            payCents: minimum,
            claimSpend: roomClaim(root, minimum, minimum, id),
            outboxDir: out,
            filesPrefix: "agenc://files/",
            log: () => {},
          },
          token,
          await macHost(),
          await loadRoomAssets(image!, arch, acpPins[arch]),
          monotonicMs() + jobSeconds * 1000,
        );
        expect(r, JSON.stringify({ r, requests, trace: transport.trace.slice(-30) })).toMatchObject({
          ok: true,
          files: 1,
          commands: 1,
        });
        expect(proposed).toBe(true);
        expect(requests).toHaveLength(2);
        const files = await readdir(out);
        expect(files).toHaveLength(1);
        expect(await readFile(join(out, files[0]!), "utf8")).toBe(marker);
      } finally {
        transport.permissionMs = 0;
        await rm(root, { recursive: true, force: true });
      }
    },
    (jobSeconds + 20) * 1000,
  );
}
