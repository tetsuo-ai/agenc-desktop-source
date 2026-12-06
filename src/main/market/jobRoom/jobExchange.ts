import { createHash } from "node:crypto";
import { checkOutputAgreement, type ExchangeReceipt, type OutputAgreement, type PrivateRequirement } from "../../../vendor/agenc-wallet/job-exchange.js";
import { inboxImage } from "./room.js";
import { outputRepairs, readExport, type ExportedFile } from "./files.js";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

interface InputFile { name: string; bytes: number; sha256: string; base64: string }
interface Bundle { processing?: string; outputs?: OutputAgreement; version: number; salt: string; files: InputFile[]; text: string }

/** The wallet authenticates and decrypts the packet before calling this host.
 * `room` is the host's grant for this particular run. Supply this disk on every
 * command; private inputs live on a read-only tmpfs, never in pictures/outbox. */
export function privateRoomInbox(requirement: PrivateRequirement, room: string, bundle: Bundle, processing?: string) {
  if (bundle.processing !== processing) throw new Error("The approved model processing changed.");
  if (requirement.version !== 1 || !requirement.required || !/^[a-f0-9]{64}$/.test(room) ||
      !/^[a-f0-9]{64}$/.test(bundle.salt) || !Number.isSafeInteger(bundle.version) || bundle.version < 1 ||
      bundle.text !== "" || !bundle.files.length || bundle.files.length > 8) throw new Error("Invalid private input manifest.");
  const names = new Set<string>();
  const files = bundle.files.map(file => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(file.name) || file.name.includes("..") || names.has(file.name.toLowerCase()) ||
        !Number.isSafeInteger(file.bytes) || file.bytes < 1 || file.bytes > 262144 || typeof file.base64 !== "string" ||
        file.base64.length !== Math.ceil(file.bytes / 3) * 4) throw new Error("Invalid private input file.");
    names.add(file.name.toLowerCase());
    const bytes = Buffer.from(file.base64, "base64");
    if (bytes.length !== file.bytes || bytes.toString("base64") !== file.base64 || hash(bytes) !== file.sha256) throw new Error("Private input failed verification.");
    return { name: file.name, bytes };
  });
  const manifest = bundle.files.map(f => [f.name, f.bytes, f.sha256]);
  const commitment = hash(JSON.stringify(["agenc.private-bundle.v1", bundle.salt, bundle.version, hash(""), manifest, ...(bundle.outputs ? [checkOutputAgreement(bundle.outputs)] : []), ...(bundle.processing !== undefined ? [bundle.processing] : [])]));
  if (commitment !== requirement.commitment) throw new Error("The private input version changed.");
  const receipt: ExchangeReceipt = { commitment, version: bundle.version, manifest: commitment, room };
  const index = { receipt, salt: bundle.salt, files: manifest, ...(bundle.processing !== undefined && { processing: bundle.processing }), ...(bundle.outputs && { outputs: checkOutputAgreement(bundle.outputs) }) };
  const manifestBytes = Buffer.from(JSON.stringify(index));
  const header = Buffer.alloc(512);
  header.write(`JOBPRIVATE1 ${files.length} ${manifestBytes.length}\n`, "ascii");
  const padding = Buffer.alloc((512 - manifestBytes.length % 512) % 512);
  const image = Buffer.concat([header, manifestBytes, padding, inboxImage(files).subarray(512)]);
  return { image, receipt };
}

/** Read on the guest's privileged status channel before the job runs. */
export function verifiedImport(line: string, expected: ExchangeReceipt) {
  const fields = line.trimEnd().split(" ");
  if (fields.length !== 4 || fields[0] !== "imported" || fields[1] !== expected.room || fields[2] !== expected.manifest ||
      fields[3] !== String(expected.version)) throw new Error("Waiting for room to verify the private files.");
  return expected;
}

export function checkRoomOutput(output: string, agreement: OutputAgreement):
  { ready: false; repairs: string[] } | { ready: true; files: ExportedFile[] } {
  const result = readExport(output);
  if (!result) return { ready: false, repairs: ["The room export could not be verified. Export the files again."] };
  const repairs = outputRepairs(result, agreement);
  return repairs.length ? { ready: false, repairs } : { ready: true, files: result.files };
}

interface WorkerExchange {
  roomInputs(): Promise<{ requirement: PrivateRequirement; room: string; bundle: Bundle }>;
  importInputs(verify: (bundle: Bundle) => Promise<ExchangeReceipt>): Promise<ExchangeReceipt>;
  returnRoomOutput(text: string, files: InputFile[]): Promise<string>;
}

/** Host callbacks matching JobRoomHooks. Only the signed commitment can reach
 * the public worker submission. Each guest boot checks its own import line. */
export async function createPrivateJobRoomHooks(exchange: WorkerExchange, room: string, processing: string) {
  const { requirement, room: grantedRoom, bundle } = await exchange.roomInputs();
  if (grantedRoom !== room) throw new Error("The confirmed room changed. Review the recipient again.");
  const { image, receipt } = privateRoomInbox(requirement, room, bundle, processing);
  const agreement = bundle.outputs ?? { requiredFiles: [], allowTextOnly: true };
  return {
    privateInput: {
      image, expected: receipt,
      async acknowledge(line: string) {
        verifiedImport(line, receipt);
        await exchange.importInputs(async current => {
          const expected = privateRoomInbox(requirement, room, current, processing).receipt;
          return verifiedImport(line, expected);
        });
      },
    },
    async delivery(answer: string, exported: string) {
      const checked = checkRoomOutput(exported, agreement);
      if (!checked.ready) return { repairs: checked.repairs };
      if (!checked.files.length && !answer.trim()) return { repairs: ["Return the agreed text or a file."] };
      const privateFiles = checked.files.map(f => ({
        name: f.name, bytes: f.bytes.length, sha256: hash(f.bytes), base64: f.bytes.toString("base64"),
      }));
      const protectedPointer = await exchange.returnRoomOutput(answer, privateFiles);
      return { files: [], protectedPointer };
    },
  };
}

/** What the wallet's per-run private exchange (`connectRoomExchange`) offers the room program. */
export interface RoomExchangeLink extends WorkerExchange {
  send(message: { id: string; kind: "question"; parent: null; body: string }): Promise<void>;
  roomTurnState(): Promise<"parked" | "expired" | "ready">;
  status(): Promise<unknown>;
}

/**
 * The job room's exchange over the wallet's link: B's private hooks for the
 * room the wallet granted, opened with the room's own processing words, and
 * the same link as the job's conversation (ask_buyer, parking).
 */
export function roomExchange(link: RoomExchangeLink) {
  return {
    async open(processing: string) {
      const { room } = await link.roomInputs();
      const hooks = await createPrivateJobRoomHooks(link, room, processing);
      return { ...hooks, conversation: { send: (m: Parameters<RoomExchangeLink["send"]>[0]) => link.send(m), roomTurnState: () => link.roomTurnState() } };
    },
  };
}

/**
 * On a resumed run, what was asked and answered before, from the job's signed
 * thread. The buyer's words are a stranger's: the room program neutralizes
 * mentions before Core reads them. Empty when nothing was answered.
 */
export function earlierAnswers(status: unknown): string {
  const entries = (status as { entries?: { message?: { id?: unknown; kind?: unknown; parent?: unknown; body?: unknown } }[] } | null)?.entries;
  if (!Array.isArray(entries)) return "";
  const messages = entries.map((e) => e?.message).filter((m): m is { id: string; kind: string; parent: string | null; body: string } =>
    !!m && typeof m.id === "string" && typeof m.kind === "string" && typeof m.body === "string");
  const lines: string[] = [];
  for (const question of messages.filter((m) => m.kind === "question")) {
    const reply = messages.find((m) => m.kind === "reply" && m.parent === question.id);
    if (reply) lines.push(`You asked the buyer: ${question.body.slice(0, 8000)}\nThe buyer answered: ${reply.body.slice(0, 8000)}`);
  }
  return lines.length ? "\nEarlier in this job:\n" + lines.join("\n") : "";
}

export function validProtectedDelivery(value: unknown): value is string {
  return typeof value === "string" && value.length === "agenc.private-output.v1:".length + 64 &&
    /^agenc\.private-output\.v[12]:[0-9a-f]{64}$/.test(value);
}
