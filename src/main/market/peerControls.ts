import { callPairedRoom } from "./pairedRoom.js";
import { builtPins } from "./jobRoom/pins.js";
import {
  readyRoomHost,
  loadRoomAssets,
  roomArch,
  ROOM_LIMITS,
} from "./jobRoom/room.js";
import { roomSelfTest } from "./jobRoom/probe.js";
import { createHash, randomUUID } from "node:crypto";
import { app } from "electron";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { jobRoomAvailability } from "./marketBoot.js";
import { marketJobRoomsDir } from "./marketRooms.js";
import { newRoomPair, roomPair, servePairedRoom } from "./pairedRoom.js";
import {
  installPairedRehearsal,
  peerProfile,
  pinnedRoom,
  savePeerProfile,
} from "./peerExecutor.js";
import { rehearseService, type ServiceDraft } from "./jobRoom/serviceBundle.js";
import { validServicePin } from "../../vendor/agenc-wallet/seller-terms.js";
import type { MarketHost } from "./marketHost.js";

export const peerFolder = (userData: string, network: string) =>
  join(
    userData,
    "wallet",
    network === "sandbox" ? "practice" : network,
    "peers",
  );
export class PeerControls {
  #close?: () => Promise<void>;
  #generation = 0;
  #starting = false;
  async resume() {
    const saved = JSON.parse(
      await readFile(join(this.#folder(), "listener.json"), "utf8"),
    );
    const pair = roomPair.parse(saved.pair);
    return this.serve({
      agent: saved.agent,
      digest: pair.pin,
      host: pair.host,
      port: pair.port,
    });
  }
  constructor(
    private readonly host: MarketHost,
    private readonly userData: string,
  ) {}
  #folder() {
    return peerFolder(this.userData, this.host.callScope());
  }
  async status() {
    try {
      const p = roomPair.parse(
        JSON.parse(await readFile(peerProfile(this.#folder()), "utf8")),
      );
      return {
        host: p.host,
        port: p.port,
        pin: p.pin,
        pairedListener: existsSync(join(this.#folder(), "listener.json")),
        serving: !!this.#close,
      };
    } catch {
      return {
        host: null,
        pairedListener: existsSync(join(this.#folder(), "listener.json")),
        serving: !!this.#close,
      };
    }
  }
  async pair(value: unknown) {
    const { agent, invitation } = z
      .object({
        agent: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
        invitation: roomPair,
      })
      .strict()
      .parse(value);
    const active = await this.host.call("overview", {});
    if (
      !active.ok ||
      !(
        active.result as import("../../vendor/agenc-wallet/types.js").WalletOverview
      ).agents.some((a) => a.id === agent)
    )
      throw new Error("Choose a seller from this wallet.");
    const pair = { ...invitation, seller: agent };
    await installPairedRehearsal(
      join(this.#folder(), "..", "earn", agent),
      pair,
    );
    await savePeerProfile(this.#folder(), pair);
    return this.status();
  }
  async forget() {
    await rm(peerProfile(this.#folder()), { force: true });
    return this.status();
  }
  async close() {
    this.#generation++;
    const stop = this.#close;
    this.#close = undefined;
    await stop?.();
  }
  async revoke() {
    await this.close();
    await rm(join(this.#folder(), "listener.json"), { force: true });
  }
  async #local(agent: string) {
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(agent))
      throw new Error("Choose a seller.");
    const result = await this.host.call("overview", {});
    if (
      !result.ok ||
      !(
        result.result as import("../../vendor/agenc-wallet/types.js").WalletOverview
      ).agents.some((a) => a.id === agent)
    )
      throw new Error("Choose a seller in this wallet.");
    const room = jobRoomAvailability({
      env: process.env,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      userDataPath: this.userData,
    });
    if (!room.available) throw new Error(room.reason);
    const stateDir = join(this.#folder(), "..", "earn", agent);
    const vfkit = join(room.place.program, "..", "vfkit");
    return {
      stateDir,
      assetsDir: room.place.assetsDir,
      roomsDir: marketJobRoomsDir(this.userData),
      ...(existsSync(vfkit) && { vfkit }),
    };
  }
  async bindJob(jobId: string) {
    const result = await this.host.call("jobs.get", { jobId });
    if (!result.ok) throw new Error(result.error.message);
    const job = (
      result.result as {
        job: import("../../vendor/agenc-wallet/types.js").JobView;
      }
    ).job;
    const file = peerProfile(this.#folder());
    let room: string;
    if (existsSync(file)) {
      const pair = roomPair.parse(JSON.parse(await readFile(file, "utf8")));
      await callPairedRoom(pair);
      room = pair.pin;
    } else {
      const local = await this.#local(job.agentId);
      const host = await readyRoomHost(
        local.vfkit ? { vfkit: local.vfkit } : {},
      );
      const arch = roomArch(host),
        assets = await loadRoomAssets(local.assetsDir, arch, builtPins()[arch]);
      if (!(await roomSelfTest(host, assets, local.roomsDir, ROOM_LIMITS)).ok)
        throw new Error("The selected room failed its self-test.");
      room = createHash("sha256")
        .update(
          JSON.stringify([
            "agenc-job-room",
            arch,
            assets.pin.kernel.sha256,
            assets.pin.rootfs.sha256,
          ]),
        )
        .digest("hex");
    }
    const answer = await this.host.call("jobs.bindRoom", { jobId, room });
    if (!answer.ok) throw new Error(answer.error.message);
    return { bound: true };
  }
  async rehearse(agent: string, draft: ServiceDraft, sample: string) {
    if (
      !draft ||
      !Array.isArray(draft.files) ||
      draft.files.some((f) => !(f.bytes instanceof Uint8Array)) ||
      typeof sample !== "string" ||
      Buffer.byteLength(sample) > 256 * 1024
    )
      throw new Error("Choose service files and a sample request.");
    return rehearseService(await this.#local(agent), draft, sample);
  }
  async serve(raw: unknown) {
    if (this.#starting || this.#close)
      throw new Error("The room is already starting or serving.");
    this.#starting = true;
    try {
      return await this.#serve(raw, this.#generation, this.#folder());
    } finally {
      this.#starting = false;
    }
  }
  async #serve(raw: unknown, generation: number, folder: string) {
    const current = () =>
      generation === this.#generation && folder === this.#folder();
    const { agent, digest, host, port } = z
      .object({
        agent: z.string(),
        digest: z.string().regex(/^[a-f0-9]{64}$/),
        host: z.string().min(1).max(253),
        port: z.number().int().min(1024).max(65535),
      })
      .strict()
      .parse(raw);
    if (this.#close) throw new Error("Disconnect the current room first.");
    const local = await this.#local(agent);
    const bundle = join(local.stateDir, "service-bundles", digest);
    const manifest = JSON.parse(
      await readFile(join(bundle, "manifest.json"), "utf8"),
    );
    const pin = {
      digest,
      runtimeDigest: manifest.runtimeDigest,
      permissionDigest: manifest.permissionDigest,
      capabilities: manifest.capabilities,
    };
    if (!validServicePin(pin))
      throw new Error("Choose a rehearsed service version.");
    const service = await pinnedRoom({
      bundle,
      pin,
      assets: local.assetsDir,
      rooms: local.roomsDir,
      vfkit: local.vfkit,
    });
    await service.ready();
    if (!current()) throw new Error("The selected wallet or pairing changed.");
    const path = join(folder, "listener.json");
    let pair;
    try {
      const stored = JSON.parse(await readFile(path, "utf8"));
      pair = roomPair.parse(stored.pair);
      if (
        stored.agent !== agent ||
        pair.pin !== digest ||
        pair.port !== port ||
        pair.host !== host
      )
        throw new Error(
          "Revoke the previous pairing before choosing a different service.",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      pair = newRoomPair(host, port, digest);
      await mkdir(this.#folder(), { recursive: true, mode: 0o700 });
      const temp = path + "." + randomUUID();
      try {
        await writeFile(temp, JSON.stringify({ agent, pair }), {
          mode: 0o600,
          flag: "wx",
          flush: true,
        });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
    }
    if (!current()) throw new Error("The selected wallet or pairing changed.");
    const stop = await servePairedRoom(
      pair,
      join(folder, "receipts"),
      service,
      host,
    );
    if (!current()) {
      await stop();
      throw new Error("The selected wallet or pairing changed.");
    }
    this.#close = stop;
    return pair;
  }
}
