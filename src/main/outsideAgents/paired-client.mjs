// One authenticated request per local connection. Pin the wallet's public
// key before sending either the enrollment code or a client signature.
import { connect } from "node:net";
import { createInterface } from "node:readline";
import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { forwardPurchaseIntent } from "./purchase-intent.mjs";

export async function brokerCall(profile, method, params) {
  const { invitation, key } = profile;
  const socket = connect(invitation.socket);
  const timeout = setTimeout(
    () => socket.destroy(new Error("Market did not answer.")),
    60_000,
  );
  const input = createInterface({ input: socket, crlfDelay: Infinity });
  const lines = input[Symbol.asyncIterator]();
  const send = (value) => socket.write(JSON.stringify(value) + "\n");
  const next = async () => {
    const line = await lines.next();
    if (line.done)
      throw new Error(
        "The wallet closed this connection. Check the original operation in Market.",
      );
    return JSON.parse(line.value);
  };
  try {
    const probe = randomBytes(32).toString("base64url");
    send({ probe });
    const welcome = await next();
    const pub = createPublicKey({
      key: Buffer.from(invitation.brokerKey, "base64"),
      format: "der",
      type: "spki",
    });
    if (
      welcome.protocol !== 1 ||
      !welcome.capabilities?.includes("scope") ||
      typeof welcome.challenge !== "string" ||
      !verify(
        null,
        Buffer.from(
          JSON.stringify(["agenc.market.broker.v1", probe, welcome.challenge]),
        ),
        pub,
        Buffer.from(welcome.proof, "base64"),
      )
    )
      throw new Error("Market could not verify this broker.");
    const privateKey = createPrivateKey(key);
    const clientKey = createPublicKey(privateKey)
      .export({ format: "der", type: "spki" })
      .toString("base64");
    const signed = Buffer.from(
      JSON.stringify([
        "agenc.market.pair.v1",
        invitation.id,
        welcome.challenge,
        clientKey,
      ]),
    );
    send({
      id: invitation.id,
      key: clientKey,
      signature: sign(null, signed, privateKey).toString("base64"),
      code: profile.code,
    });
    const hello = await next();
    if (!hello.ok || hello.role !== "agent")
      throw new Error(
        "Pair again in Market. The connection expired or was revoked.",
      );
    if (profile.codeFile) {
      try { unlinkSync(profile.codeFile); } catch (error) { if (error.code !== "ENOENT") throw error; }
    }
    send({ id: 1, method, params });
    const answer = await next();
    if (!answer.ok)
      throw new Error(answer.error?.message ?? "Market refused this request.");
    return answer.result;
  } finally {
    clearTimeout(timeout);
    input.close();
    socket.destroy();
  }
}

export const connectionTool = {
  name: "market_connection",
  description:
    "Read this paired connection, follow a job, catch up from a cursor or use an owner-granted job handoff.",
  inputSchema: {
    type: "object",
    properties: {
      action: {
        enum: [
          "info",
          "subscribe",
          "changes",
          "status",
          "delivery",
          "file",
          "propose",
        ],
      },
      job_id: { type: "string" },
      cursor: { type: "integer", minimum: 0 },
      sha256: { type: "string" },
      decision: { enum: ["change", "reject", "dispute"] },
      note: { type: "string" },
    },
    required: ["action"],
    additionalProperties: false,
  },
};

export function loadProfile(file) {
  const invitation = JSON.parse(readFileSync(file, "utf8"));
  const local = file + ".identity";
  let key;
  try {
    key = readFileSync(local, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const temp = local + "." + randomBytes(12).toString("hex");
    const pair = generateKeyPairSync("ed25519");
    writeFileSync(
      temp,
      pair.privateKey.export({ format: "pem", type: "pkcs8" }),
      { flag: "wx", mode: 0o600, flush: true },
    );
    try {
      linkSync(temp, local);
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
    } finally {
      unlinkSync(temp);
    }
    key = readFileSync(local, "utf8");
  }
  const codeFile = file + ".code";
  try {
    const fd = openSync(codeFile, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const file = fstatSync(fd);
      if (!file.isFile() || file.size > 4096 ||
          (process.platform !== "win32" && ((file.mode & 0o077) !== 0 || file.uid !== process.getuid()))) {
        throw new Error("The Market enrollment file is not private.");
      }
      return { invitation, key, codeFile, code: readFileSync(fd, "utf8") };
    } finally { closeSync(fd); }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    // Existing configurations may still supply a one-use code.
    return { invitation, key, code: process.env.AGENC_MARKET_PAIR_CODE };
  }
}
export async function pairedTool(file, name, args) {
  const profile = loadProfile(file);
  const call = (method, params) => brokerCall(profile, method, params);
  if (name === "market_connection") {
    const jobId = args.job_id;
    switch (args.action) {
      case "info":
        return call("connections.info", {});
      case "subscribe":
        return call("connections.subscribe", { jobId });
      case "changes":
        return call("connections.changes", { cursor: args.cursor });
      case "status":
        return call("handoff.status", { jobId });
      case "delivery":
        return call("handoff.delivery", { jobId });
      case "file":
        return call("handoff.file", { jobId, sha256: args.sha256 });
      case "propose":
        return call("handoff.propose", {
          jobId,
          action: args.decision,
          note: args.note,
        });
      default:
        throw new Error("Choose a connection action.");
    }
  }
  if (name !== "market_hire" && name !== "market_post")
    return call("connections.tool", { name, args });
  const current = await call("connections.info", {});
  const { operation_id, ...terms } = args;
  const scope = {
    installation: current.id,
    project: current.project,
    network: current.network,
    payer: current.agentId,
  };
  const result = await forwardPurchaseIntent({
    directory: join(dirname(file), "purchase-intents"),
    scope,
    method: name,
    terms,
    operationId: operation_id,
    lookup: (operationId) =>
      call("connections.tool", {
        name,
        args: terms,
        operationId,
        lookup: true,
      }),
    dispatch: (operationId) =>
      call("connections.tool", { name, args: terms, operationId }),
  });
  return { ...result.outcome, operation_id: result.operationId };
}
