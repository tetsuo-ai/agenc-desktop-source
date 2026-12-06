import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";

const revision = "63e11bc08f847399a92ab93076fda49cf9314637";
export const hasShippedSource = () => spawnSync("git", ["cat-file", "-e", revision], { stdio: "ignore" }).status === 0;

// Use the shipped code, including its wallet client, for the outgoing half of the handover.
export function shippedMarketHost(scratch: string): typeof import("../../../src/main/market/marketHost.js").MarketHost {
  const archive = join(scratch, "source.tar");
  execFileSync("git", ["archive", "--output", archive, revision, "src", "packaging/job-room", "packaging/wallet-service.json"]);
  execFileSync("tar", ["-xf", archive, "-C", scratch]);
  const module = join(scratch, "shipped.cjs");
  buildSync({ entryPoints: [join(scratch, "src/main/market/marketHost.ts")], platform: "node", format: "cjs",
    bundle: true, outfile: module, nodePaths: [resolve("node_modules")], external: ["electron"] });
  return createRequire(import.meta.url)(module).MarketHost;
}
