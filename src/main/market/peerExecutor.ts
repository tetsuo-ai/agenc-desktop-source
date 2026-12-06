import { claimCutoff, monotonicMs } from "./jobRoom/claimClock.js";
import { parseBusinessManifest } from "../../vendor/agenc-wallet/business-manifest.js";
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  validServicePin,
  type ServicePin,
} from "../../vendor/agenc-wallet/seller-terms.js";
import { checkOutputAgreement } from "../../vendor/agenc-wallet/job-exchange.js";
import { withFiles } from "../../vendor/agenc-wallet/delivery-files.js";
import { builtPins } from "./jobRoom/pins.js";
import { leaveInOutbox, outputRepairs } from "./jobRoom/files.js";
import { roomSelfTest } from "./jobRoom/probe.js";
import {
  closeRoom,
  loadRoomAssets,
  openRoom,
  readyRoomHost,
  roomArch,
  ROOM_LIMITS,
} from "./jobRoom/room.js";
import {
  loadServiceBundle,
  runServiceBundle,
} from "./jobRoom/serviceBundle.js";
import {
  callPairedRoom,
  pairedBundle,
  roomPair,
  type PeerService,
  type RoomPair,
} from "./pairedRoom.js";

export function peerProfile(dir: string) {
  return join(dir, "paired-room.json");
}
export async function installPairedRehearsal(dir: string, pair: RoomPair) {
  const bundle = await pairedBundle(pair);
  const hash = (bytes: string | Buffer) =>
    createHash("sha256").update(bytes).digest("hex");
  if (hash(bundle.manifest) !== pair.pin || bundle.proof.digest !== pair.pin)
    throw new Error("The rehearsed service changed.");
  const manifest = parseBusinessManifest(JSON.parse(bundle.manifest));
  const pin = {
    digest: pair.pin,
    runtimeDigest: manifest.runtimeDigest,
    permissionDigest: manifest.permissionDigest,
    capabilities: manifest.capabilities,
  };
  const root = join(dir, "service-bundles");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const temp = await mkdtemp(join(root, ".pair-"));
  try {
    let total = 0;
    for (const file of manifest.files) {
      const source = bundle.files.find((asset) => asset.sha256 === file.sha256);
      if (!source) throw new Error("The peer omitted a service file.");
      const bytes = Buffer.from(source.body, "base64");
      if (
        file.bytes !== bytes.length ||
        bytes.toString("base64") !== source.body ||
        hash(bytes) !== file.sha256 ||
        (total += bytes.length) > 4 * 1024 * 1024
      )
        throw new Error("A rehearsed service file changed.");
      await writeFile(join(temp, file.sha256), bytes, { mode: 0o600 });
    }
    await writeFile(join(temp, "manifest.json"), bundle.manifest, {
      mode: 0o600,
    });
    await writeFile(
      join(temp, "passed.json"),
      JSON.stringify({ ...bundle.proof, peer: pair.id }),
      { mode: 0o600, flush: true },
    );
    try {
      await rename(temp, join(root, pair.pin));
    } catch (error) {
      if (
        !["EEXIST", "ENOTEMPTY"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      const current = join(root, pair.pin);
      if (hash(await readFile(join(current, "manifest.json"))) !== pair.pin)
        throw error;
      for (const file of manifest.files)
        if (hash(await readFile(join(current, file.sha256))) !== file.sha256)
          throw error;
      const proof = JSON.parse(
        await readFile(join(current, "passed.json"), "utf8"),
      );
      if (proof.digest !== pair.pin || proof.passed !== true) throw error;
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return pin;
}

export async function savePeerProfile(dir: string, value: unknown) {
  const pair = roomPair.parse(value);
  // Verify the selected service in the actual remote image before replacing a standing pairing.
  await callPairedRoom(pair);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const dest = peerProfile(dir),
    temp = dest + "." + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(pair), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    await rename(temp, dest);
  } finally {
    await rm(temp, { force: true });
  }
}

export async function pinnedRoom(options: {
  bundle: string;
  pin: ServicePin;
  assets: string;
  rooms: string;
  vfkit?: string;
}): Promise<PeerService> {
  if (!validServicePin(options.pin))
    throw new Error("Choose a rehearsed service.");
  const host = await readyRoomHost(
    options.vfkit ? { vfkit: options.vfkit } : {},
  );
  const arch = roomArch(host);
  const assets = await loadRoomAssets(options.assets, arch, builtPins()[arch]);
  await mkdir(options.rooms, { recursive: true, mode: 0o700 });
  return {
    async bundle() {
      const checked = await loadServiceBundle(
        options.bundle,
        options.pin,
        assets,
      );
      const manifest = await readFile(
        join(options.bundle, "manifest.json"),
        "utf8",
      );
      const proof = JSON.parse(
        await readFile(join(options.bundle, "passed.json"), "utf8"),
      );
      return {
        manifest,
        proof: { digest: proof.digest, passed: proof.passed },
        files: checked.files.map((file) => ({
          sha256: createHash("sha256").update(file.bytes).digest("hex"),
          body: Buffer.from(file.bytes).toString("base64"),
        })),
      };
    },
    async ready() {
      await loadServiceBundle(options.bundle, options.pin, assets);
      if (!(await roomSelfTest(host, assets, options.rooms, ROOM_LIMITS)).ok)
        throw new Error("The room self-test failed.");
    },
    async run(job, signal) {
      if (job.pin !== options.pin.digest)
        throw new Error("Choose the paired service.");
      const service = await loadServiceBundle(
        options.bundle,
        options.pin,
        assets,
      );
      const dir = await mkdtemp(join(options.rooms, "paired-"));
      try {
        const room = await openRoom(host, assets, join(dir, "room"));
        try {
          const answer = await runServiceBundle(
            room,
            service.manifest,
            service.files,
            job.request,
            signal,
          );
          return {
            answer: answer.answer,
            costCents: Math.ceil(answer.costUsd * 100),
            costUsd: answer.costUsd,
            files: answer.files.map((f) => ({
              name: f.name,
              body: f.bytes.toString("base64"),
              sha256: createHash("sha256").update(f.bytes).digest("hex"),
            })),
          };
        } finally {
          await closeRoom(room);
        }
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

export async function peerCommand(
  mode: string,
  argv: readonly string[],
): Promise<number> {
  const pairing = argv[1]?.startsWith("pair:") ? argv[1] : undefined;
  if (pairing) argv = [argv[0]!,...argv.slice(2)];
  const [profile, task, pin, deadline, pay, outbox, prefix] = argv;
  if (!profile || !isAbsolute(profile))
    throw new Error("Choose a paired room in Market.");
  const profileFile = await open(profile, "r");
  let pair: RoomPair, fileIdentity: string;
  try {
    const stat = await profileFile.stat({bigint:true});
    fileIdentity = ["peer-file",stat.dev,stat.ino,stat.ctimeNs].join(":");
    pair = roomPair.parse(JSON.parse(await profileFile.readFile("utf8")));
  } finally { await profileFile.close(); }
  if (pairing && pairing !== "pair:" + pair.id) throw new Error("The paired executor changed.");
  if (mode === "peer-ready") {
    if (task && task !== pair.pin)
      throw new Error("The peer serves a different service version.");
    await callPairedRoom(pair);
    return 0;
  }
  // The wallet may supply the same trusted execution context it gives local rooms.
  // Never pass that context, its receipt path, or the local seller to the peer.
  const context = argv.length === 10 ? JSON.parse(argv[8]!) : undefined;
  if (
    context &&
    ((context.executor && context.executor !== "pair:" + pair.id && context.executor !== fileIdentity) || context.task !== task ||
      context.pin?.digest !== pin ||
      typeof context.request !== "string")
  )
    throw new Error("The service execution context changed.");
  const request = context?.request ?? argv.at(-1);
  let usagePath: string | undefined;
  if (context?.receipt) {
    if (!pair.seller || !task || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(task))
      throw new Error("Unknown seller reservation.");
    const file = String(context.receipt);
    const directory = resolve(
      dirname(profile),
      "..",
      "earn",
      pair.seller,
      "service-usage",
      task,
    );
    if (
      dirname(file) !== directory ||
      !/^[0-9a-f-]{36}\.receipt$/.test(basename(file)) ||
      (await readFile(file.replace(/\.receipt$/, ".reserve"), "utf8")) !== pay
    )
      throw new Error("The wallet reservation changed.");
    usagePath = file;
  }
  if (
    mode !== "peer-job" ||
    ![9, 10].includes(argv.length) ||
    !request ||
    !task ||
    !pin ||
    pin !== pair.pin ||
    !deadline ||
    !/^\d+$/.test(pay ?? "") ||
    process.env.AGENC_JOB_REVIEW_INPUTS === "1"
  )
    throw new Error("No verified grant for this job.");
  const cutoff = Math.min(claimCutoff(deadline),monotonicMs()+14*60_000);
  const remainingMs = cutoff - monotonicMs();
  if (remainingMs <= 0) throw new Error("The claim deadline passed.");
  const ledgerUsage = context?.claimRound && isAbsolute(context.claimRound) ? context.claimRound + ".usage" : null;
  const recordLedger = async (costUsd:number|null) => {
    if (!ledgerUsage) return;
    const temporary = ledgerUsage + "." + randomUUID();
    try {
      await writeFile(temporary,JSON.stringify({reservedCents:Number(pay),costUsd}),{flag:"wx",mode:0o600,flush:true});
      await rename(temporary,ledgerUsage);
      const directory = await open(dirname(ledgerUsage),"r");
      try {await directory.sync();} finally {await directory.close();}
    } finally {await rm(temporary,{force:true});}
  };
  if (ledgerUsage) {
    // A paired rehearsal runs a pinned script with no model access.
    await writeFile(context.claimRound + ".counts", JSON.stringify({tokens:0,calls:0}), {flag:"wx",mode:0o600,flush:true});
  }
  await recordLedger(null);
  const receipt = await callPairedRoom(pair, {
    task,
    pin,
    request,
    budgetCents: Number(pay),
    remainingMs,
  },cutoff);
  if (!receipt) throw new Error("The paired room did not deliver this job.");
  const { answer, files } = receipt.delivery;
  const receipts = join(dirname(profile), "received");
  await mkdir(receipts, { recursive: true, mode: 0o700 });
  if (usagePath) {
    // One physical execution can answer several retries or local reservations.
    const allocation = join(receipts, receipt.digest + ".usage");
    let charged = basename(usagePath);
    try {
      await writeFile(allocation, charged, {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      charged = await readFile(allocation, "utf8");
      if (!/^[0-9a-f-]{36}\.receipt$/.test(charged))
        throw new Error("Invalid prior usage allocation.");
    }
    const record = async (path: string, costUsd: number | null) => {
      const bytes = JSON.stringify({ costUsd });
      try {
        await writeFile(path, bytes, { flag: "wx", mode: 0o600, flush: true });
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== "EEXIST" ||
          (await readFile(path, "utf8")) !== bytes
        )
          throw error;
      }
    };
    await recordLedger(charged === basename(usagePath) ? receipt.delivery.costUsd ?? null : 0);
    await record(
      join(dirname(usagePath), charged),
      receipt.delivery.costUsd ?? null,
    );
    if (charged !== basename(usagePath)) await record(usagePath, 0);
  }
  const exported = files.map(file => ({name:file.name, bytes:Buffer.from(file.body,"base64")}));
  if (context?.outputs && outputRepairs({files:exported, skipped:[]},checkOutputAgreement(context.outputs)).length)
    throw new Error("The paired delivery does not meet the agreed outputs.");
  const destination = join(receipts, receipt.digest + ".json");
  const temporary = destination + "." + randomUUID();
  try {
    await writeFile(
      temporary,
      JSON.stringify({
        task,
        pin,
        peer: pair.id,
        digest: receipt.digest,
        elapsedMs: receipt.elapsedMs,
        costCents: receipt.delivery.costCents,
        answerHash: createHash("sha256").update(answer).digest("hex"),
        files: files.map(({ name, sha256 }) => ({ name, sha256 })),
      }),
      { flag: "wx", mode: 0o600, flush: true },
    );
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
  if (
    files.length &&
    (!outbox ||
      !isAbsolute(outbox) ||
      !prefix ||
      !/^(https|agenc):\/\//.test(prefix))
  )
    throw new Error("The wallet has no file delivery store.");
  const listed = files.length
    ? await leaveInOutbox(outbox!, exported)
    : [];
  if (listed.length !== files.length) throw new Error("Invalid delivery type.");
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(withFiles(answer, listed, prefix ?? "") + "\n", (e) =>
      e ? reject(e) : resolve(),
    ),
  );
  return 0;
}
