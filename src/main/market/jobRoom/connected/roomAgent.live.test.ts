import { standinKey } from "../../../../../tests/fixtures/room-acp/standin-key.mjs";
import { monotonicMs } from "../claimClock.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import { splitDelivery } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { readyRoomHost, loadRoomAssets } from "../room.js";
import { runRoomAgent } from "./run.js";
import { agentPins } from "./images.js";

const transport = vi.hoisted(() => ({ send: vi.fn<typeof fetch>() }));
vi.mock("./upstream.js", () => ({ providerFetch: transport.send }));
const fixture = process.env.AGENC_AGENT_ROOM_FIXTURE;
// On a Mac the room runs in vfkit: AGENC_VFKIT names the pinned vfkit, and the room is arm64 there.
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
const host = () => readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
const native = process.env.AGENC_AGENT_ROOM_NATIVE;
const evidence = process.env.AGENC_AGENT_ROOM_EVIDENCE;

for (const [name, dir] of [
  ["stand-in", fixture],
  ["native", native],
] as const) {
  it.skipIf(!dir)(
    `finishes a ${name} Claude job in a VM with a local provider`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "agent-room-"));
      const token = standinKey();
      const calls: string[] = [];
      const requestBytes: number[] = [];
      const logs: string[] = [];
      const server = createServer(async (req, res) => {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const raw = Buffer.concat(chunks);
        requestBytes.push(raw.length);
        const messages = JSON.stringify(JSON.parse(raw.toString()).messages);
        if (
          req.headers.authorization !== "Bearer " + token ||
          !["/v1/messages/count_tokens", "/v1/messages"].includes(req.url!)
        )
          return void res.writeHead(403).end();
        calls.push(req.url!);
        res.setHeader("Content-Type", "application/json");
        const useTool = name === "native" && !messages.includes("tool_result");
        const content = useTool
          ? [
              {
                type: "tool_use",
                id: "toolu_room",
                name: "Bash",
                input: { command: "mkdir -p /work/outbox && echo welcome > /work/outbox/answer.txt" },
              },
            ]
          : [{ type: "text", text: "Local provider completed the practice job." }];
        res.end(
          JSON.stringify(
            req.url!.endsWith("count_tokens")
              ? { input_tokens: 200 }
              : {
                  content,
                  stop_reason: useTool ? "tool_use" : "end_turn",
                  usage: { input_tokens: 200, output_tokens: 12 },
                },
          ),
        );
      });
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      transport.send.mockImplementation((input, init) => {
        const u = new URL(String(input));
        if (u.origin !== "https://api.anthropic.com") throw new Error("Unexpected provider.");
        return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${u.pathname}`, init);
      });
      try {
        // Only the test harness accepts the fixture's freshly built pin.
        const pin =
          name === "native"
            ? agentPins[arch]
            : JSON.parse(await readFile(join(dir!, "manifest.json"), "utf8"));
        const assets = await loadRoomAssets(dir!, arch, pin);
        const opts = {
          agencCommand: "/unused",
          assetsDir: dir!,
          roomDir: join(root, "room"),
          env: {},
          seconds: 85,
          request: "Write one line about the practice job.",
          payCents: 100, claimSpend: roomClaim(root, 100),
          outboxDir: join(root, "out"),
          filesPrefix: "agenc://files/",
          log: (s: string) => logs.push(s),
        };
        const result = await runRoomAgent(opts, token, await host(), assets, monotonicMs() + 85_000);
        expect(result, JSON.stringify({ result, calls })).toMatchObject({
          ok: true,
          costUsd: name === "native" ? 0.00052 : 0.00026,
        });
        if (!result.ok) throw new Error("No delivery.");
        expect(splitDelivery(result.answer).text).toContain("Local provider completed the practice job.");
        expect(requestBytes[0]).toBeLessThanOrEqual(18*1024 + Buffer.byteLength(JSON.stringify(opts.request)));
        if (evidence) {
          await mkdir(evidence,{recursive:true});
          await writeFile(join(evidence,name+"-request-sizes.json"),JSON.stringify({promptBytes:Buffer.byteLength(JSON.stringify(opts.request)),requestBytes}));
        }
        const routes = ["/v1/messages/count_tokens", "/v1/messages"];
        expect(calls).toEqual(name === "native" ? [...routes, ...routes] : routes);
        expect(result.commands).toBeGreaterThan(0);
        expect(await readdir(opts.roomDir)).toEqual([]);
        expect(JSON.stringify([logs, result])).not.toContain(token);
        if (name === "native") {
          const delivery = splitDelivery(result.answer).files.find((f) => f.name === "answer.txt");
          expect(await readFile(join(opts.outboxDir, delivery!.sha256), "utf8")).toBe("welcome\n");
          return;
        }
        const item = splitDelivery(result.answer).files.find((f) => f.name === "room-proof.txt")!;
        const snapshot = await readFile(join(opts.outboxDir, item.sha256), "utf8");
        const observed = JSON.parse(snapshot);
        const packets = Buffer.from(observed.capture, "base64");
        expect(observed.interfaces).toEqual(["lo"]);
        expect(observed.boundary).toEqual({ jobUid: 1000, relayUid: 1001, deviceUid: 1001, deviceMode: 0o600 });
        expect(packets.includes(Buffer.from("Bearer room-placeholder"))).toBe(true);
        expect(packets.includes(Buffer.from("Local provider completed"))).toBe(true);
        expect(packets.includes(Buffer.from(token))).toBe(false);
        expect(observed.slots).toHaveLength(2);
        expect(observed.slots[0]).toContain("Bearer room-placeholder");
        expect(observed.slots[1]).toContain("Local provider completed");
        expect(observed.slots.join("")).not.toContain(token);
        const disk = inflateSync(Buffer.from(observed.disk, "base64"));
        expect(disk.length).toBe(2 * (1024 * 1024 + 4096));
        expect(disk.includes(Buffer.from(token))).toBe(false);
        const envs: string[] = [],
          argv: string[] = [];
        for (const [path, encoded] of Object.entries(observed.files)) {
          const content = Buffer.from(encoded as string, "base64");
          expect(content.includes(Buffer.from(token)), path).toBe(false);
          if (path.endsWith("/environ")) envs.push(content.toString());
          if (path.endsWith("/cmdline")) argv.push(content.toString());
        }
        expect(envs.some((s) => s.includes("ANTHROPIC_AUTH_TOKEN=room-placeholder"))).toBe(true);
        expect(argv.some((s) => s.includes("/agent/claude"))).toBe(true);
        expect(Object.keys(observed.files)).toContain("/work/outbox/answer.txt");
        if (evidence) {
          await mkdir(evidence, { recursive: true });
          await writeFile(join(evidence, "room-loopback.pcap"), packets);
          await writeFile(join(evidence, "room-model.raw"), disk);
          await writeFile(join(evidence, "room-snapshot.json"), snapshot);
          await writeFile(
            join(evidence, "room-observations.json"),
            JSON.stringify(
              {
                interfaces: observed.interfaces,
                boundary: observed.boundary,
                paths: Object.keys(observed.files),
                processEnvironments: envs.length,
                argumentLists: argv.length,
                packetBytes: packets.length,
                modelDiskFrames: observed.slots.length,
                modelDiskBytes: disk.length,
                placeholderSeen: true,
                hostTokenSeen: false,
                providerCalls: calls,
                roomAfterClose: await readdir(opts.roomDir),
              },
              null,
              2,
            ),
          );
        }
      } finally {
        server.closeAllConnections();
        await new Promise<void>((r) => server.close(() => r()));
        await rm(root, { recursive: true, force: true });
      }
    },
    105_000,
  );
}

it.skipIf(!fixture)(
  "stops the VM and an active provider call when the seller stops a job",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "stop-agent-room-"));
    const stop = new AbortController();
    let cancelled = false;
    const token = standinKey();
    const roomDir = join(root, "room");
    transport.send.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              cancelled = true;
              reject(new Error("Stopped"));
            },
            { once: true },
          );
          stop.abort();
        }),
    );
    try {
      const pin = JSON.parse(await readFile(join(fixture!, "manifest.json"), "utf8"));
      const assets = await loadRoomAssets(fixture!, arch, pin);
      const result = await runRoomAgent(
        {
          agencCommand: "room-agent",
          assetsDir: fixture!,
          roomDir,
          env: {},
          seconds: 45,
          request: "Write one line.",
          payCents: 12, claimSpend: roomClaim(root, 12),
          outboxDir: null,
          filesPrefix: null,
          signal: stop.signal,
          log: () => {},
        },
        token,
        await host(),
        assets,
        monotonicMs() + 45_000,
      );
      expect(cancelled).toBe(true);
      expect(result).toEqual({ ok: false, reason: "The Claude Code job stopped or reached its deadline." });
      expect(JSON.stringify(result)).not.toContain(token);
      expect(await readdir(roomDir)).toEqual([]);
    } finally {
      stop.abort();
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

it.skipIf(!fixture)("keeps the cost of failed file delivery and refuses a second allowance", async () => {
  const root = await mkdtemp(join(tmpdir(), "room-claim-spend-"));
  try {
    const claimSpend = roomClaim(root, 10);
    const recorded = () => readFile(claimSpend.receipt, "utf8").then(JSON.parse).catch(() => "missing");
    let held: unknown;
    transport.send.mockReset().mockImplementation(async url => {
      if (String(url).endsWith("count_tokens")) return Response.json({ input_tokens: 10 });
      held = await recorded();
      return Response.json({ content: [{ type: "text", text: "Local result." }], stop_reason: "end_turn",
        usage: { input_tokens: 80_000, output_tokens: 0 } });
    });
    const assets = await loadRoomAssets(fixture!, arch, JSON.parse(await readFile(join(fixture!, "manifest.json"), "utf8")));
    const opts = { claimSpend, agencCommand: "room-agent", assetsDir: fixture!, roomDir: join(root, "agent_1"),
      env: {}, seconds: 75, request: "Make a file.", payCents: 10, outboxDir: join(root, "out"),
      filesPrefix: "agenc://files/", log: () => {}, outputAgreement: { requiredFiles: ["missing.txt"], allowTextOnly: false } };
    const machine = await host();
    const run = () => runRoomAgent(opts, "~Q~W~U~Z~L~S~J~T~", machine, assets, monotonicMs() + 75_000);
    expect(await run()).toMatchObject({ ok: false, reason: "The room could not verify the promised files." });
    expect(held).toEqual({ costUsd: null });
    expect(await recorded()).toEqual({ costUsd: 0.08 });
    expect(await run()).toMatchObject({ ok: false });
    opts.claimSpend = roomClaim(root, 10);
    expect(await run()).toMatchObject({ ok: false });
    expect(transport.send).toHaveBeenCalledTimes(2);
    expect(await recorded()).toEqual({ costUsd: 0.08 });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 100_000);
