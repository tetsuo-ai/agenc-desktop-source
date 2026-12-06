// The wall around an outside agent and a private job's per-run exchange socket. The wallet serves it, with its
// token file, in the folder of its own socket (agenc-wallet `serveRoomExchange`, `roomExchangeDir`): Desktop's
// wallet in `walletSocketDir`, a wallet started by hand in `<temp>/agenc-wallet-<uid>`. Both are denied places.
import { dirname } from "node:path";
import { expect, it } from "vitest";
import { marketSocketPath } from "../market/marketHost.js";
import { bubblewrapCommand, canonicalPath, deniedPaths, seatbeltCommand, standaloneWalletSocketDir, type ConfinementPlan } from "./confinement.js";

const temp = "/private/var/folders/x/T";
const plan: ConfinementPlan = { harness: "codex", home: "/Users/p", cwd: "/Users/p/proj", userDataPath: "/Users/p/Library/Application Support/AgenC",
  controlSocketDir: "/private/tmp/agenc-dc-1", walletSocketDir: `${temp}/agenc-desktop-wallet-501`, configDir: "/private/tmp/agenc-oa-1", tempDir: temp, uid: 501 };
const covered = (path: string, places: readonly string[]) => places.some((denied) => path === denied || path.startsWith(denied + "/"));

it("the macOS wall refuses the exchange socket and its token file, to read and to connect", () => {
  const profile = seatbeltCommand(plan, { file: "/usr/local/bin/codex", args: [] }, "/private/tmp/agenc-oa-1/p.sb").files[0]!.content;
  expect(profile).toContain("(allow default)");
  for (const folder of [plan.walletSocketDir, standaloneWalletSocketDir(temp, 501)]) {
    expect(folder.startsWith(temp + "/agenc-")).toBe(true);
    for (const file of [`${folder}/rx-0123456789ab.sock`, `${folder}/rx-0123456789ab.key`]) expect(covered(file, deniedPaths(plan)), file).toBe(true);
    expect(profile).toContain(`(deny file-read* file-write* (subpath "${folder}"))`);
    expect(profile).toContain(`(deny network-outbound (remote unix-socket (subpath "${folder}")))`);
  }
  // A fresh folder in the shared temp folder is in no denied place: the wallet must never serve there.
  expect(covered(`${temp}/agenc-rx-AbCdEf/x.sock`, deniedPaths(plan))).toBe(false);
});

it("the wall's wallet folder is the folder Desktop's wallet service listens in, on every network", () => {
  const userData = "/home/p/.config/AgenC";
  expect(dirname(marketSocketPath(userData, "mainnet"))).toBe(dirname(marketSocketPath(userData, "sandbox")));
});

it("the Linux wall covers both folders where the temp folder is not /tmp, and has a /tmp and process list of its own", () => {
  const linux: ConfinementPlan = { ...plan, home: "/home/p", cwd: "/home/p/proj", userDataPath: "/home/p/.config/AgenC", tempDir: "/home/p/tmp",
    walletSocketDir: "/home/p/tmp/agenc-desktop-wallet-501", controlSocketDir: "/tmp/agenc-dc-1", configDir: "/tmp/agenc-oa-1" };
  const { args } = bubblewrapCommand(linux, { file: "/usr/bin/codex", args: [] }, { exists: () => "dir", scope: null, devices: () => [], runEntries: () => [] });
  const line = args.join(" ");
  expect(line).toContain("--unshare-pid");
  expect(line).toContain("--tmpfs /tmp");
  // Denied places are covered as this computer resolves them, links followed (launcher.test.ts writes them the same
  // way): /home/p stays as it is on Linux, and where /home is a link (a Mac that links it into /System/Volumes/Data)
  // the wall covers the folder it leads to.
  expect(line).toContain(`--tmpfs ${canonicalPath("/home/p/tmp/agenc-desktop-wallet-501")}`);
  expect(line).toContain(`--tmpfs ${canonicalPath("/home/p/tmp/agenc-wallet-501")}`);
});
