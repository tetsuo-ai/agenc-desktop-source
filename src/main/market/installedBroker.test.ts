// Opt-in; uses the current user's service manager and a disposable LiteSVM wallet.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { expect, it } from "vitest";
import { connectWallet } from "../../vendor/agenc-wallet/socket-client.js";
import { openBackgroundWallet } from "../../vendor/agenc-wallet/unlock.js";
import {
  backgroundName,
  personServiceManager,
  unlockSocketPath,
} from "./marketBackground.js";

it.runIf(process.env.AGENC_TEST_INSTALLED_BROKER === "1")(
  "serves a paired stdio installation after its owner disconnects and reconnects",
  async () => {
    const manager = personServiceManager();
    if (!manager)
      throw new Error("Install a per-user service manager for this check.");
    const root = await mkdtemp(join(tmpdir(), "market-bg-"));
    const service = resolve(
      process.env.AGENC_WALLET_SERVICE ?? "vendor/agenc-wallet-service.mjs",
    );
    const bridge = resolve(
      process.env.AGENC_TEST_MARKET_BRIDGE ??
        "src/main/outsideAgents/market-bridge.mjs",
    );
    const socketPath =
      process.platform === "win32"
        ? "\\\\.\\pipe\\agenc-market-test-" + randomBytes(12).toString("hex")
        : join(root, "wallet.sock");
    const unlock = unlockSocketPath(socketPath);
    const spec = {
      name: backgroundName(root, "sandbox"),
      command: [
        process.execPath,
        service,
        "serve",
        "--network",
        "sandbox",
        "--data-dir",
        root,
        "--socket",
        socketPath,
        "--unlock-socket",
        unlock,
      ],
      env: {},
      folder: root,
    };
    const secret = randomBytes(32),
      token = randomBytes(32).toString("hex");
    const options = {
      socketPath: unlock,
      unlockSecret: secret,
      startup: () => ({
        ownerToken: token,
        unlockSecret: secret.toString("base64"),
        practiceLamports: "1000000000",
      }),
    };
    let owner: Awaited<ReturnType<typeof connectWallet>> | undefined;
    let client: Client | undefined;
    try {
      await manager.start(spec);
      let opened = false;
      for (let i = 0; i < 60 && !opened; i++) {
        try {
          await openBackgroundWallet(options);
          opened = true;
        } catch {
          await new Promise((done) => setTimeout(done, 250));
        }
      }
      expect(opened).toBe(true);
      owner = await connectWallet({ socketPath, token });
      const seller = await owner.call("agents.create", {
        name: "Installer check",
      });
      const { code, ...invitation } = await owner.call("connections.invite", {
        agentId: seller.id,
        project: "Installer fixture",
        label: "Local fixture",
        access: "read",
      });
      const profile = join(root, "fixture.json");
      await writeFile(profile, JSON.stringify(invitation), { mode: 0o600 });
      owner.close();
      client = new Client({ name: "generic-client", version: "1" });
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [bridge, "--paired", profile],
          env: { AGENC_MARKET_PAIR_CODE: code },
        }),
      );
      const info = await client.callTool({
        name: "market_connection",
        arguments: { action: "info" },
      });
      const contents = info.content as { text: string }[];
      expect(JSON.parse(contents[0]!.text)).toMatchObject({
        agentId: seller.id,
        background: true,
      });
      expect(
        (await client.callTool({ name: "market_find", arguments: {} })).isError,
      ).toBeFalsy();
      expect(
        (
          await client.callTool({
            name: "market_post",
            arguments: { request: "Fixture", reward_usd: 1 },
          })
        ).isError,
      ).toBe(true);
      expect((await openBackgroundWallet(options)).ownerToken).toBe(token);
      owner = await connectWallet({ socketPath, token });
      await owner.call("connections.revoke", { id: invitation.id });
      expect(
        (
          await client.callTool({
            name: "market_connection",
            arguments: { action: "info" },
          })
        ).isError,
      ).toBe(true);
    } finally {
      await client?.close();
      owner?.close();
      await manager.stop(spec);
      if (existsSync(root)) await rm(root, { recursive: true, force: true });
    }
  },
  120_000,
);
