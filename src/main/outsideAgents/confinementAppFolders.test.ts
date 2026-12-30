/**
 * macOS: other apps' folders stay whole where they are (~/Library's Containers, Group Containers, Application Support,
 * HTTPStorages and Caches), so what is private by its name in them stays where the wall names it. Files one by one, a
 * chat's own folder there, and the folders of developer tools go on as before.
 */
import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { seatbeltCommand, type ConfinementPlan } from "./confinement.js";
import { HARNESSES, type HarnessId } from "./harnesses.js";
import { MAC_TOOL_FOLDERS } from "./privatePlaces.js";
import { macAllows } from "./wallModel.js";

const cleanup: string[] = [];
afterEach(() => { for (const path of cleanup.splice(0)) rmSync(path, { recursive: true, force: true }); });

const SUPPORT = "/Users/p/Library/Application Support";
const plan: ConfinementPlan = { harness: "claude-code", home: "/Users/p", cwd: "/Users/p/project", userDataPath: `${SUPPORT}/AgenC`, walletSocketDir: "/Users/p/w",
  configDir: "/Users/p/config", worktreesRoot: `${SUPPORT}/AgenC Worktrees`, tempDir: "/private/var/folders/ab/c0d1/T", uid: 501 };
const profileOf = (of: Partial<ConfinementPlan> = {}) =>
  seatbeltCommand({ ...plan, ...of }, { file: "/bin/sh", args: [] }, "/Users/p/config/agenc-outside-agent.sb").files[0]!.content;
const folders = ["App", "Vendor/App", "Vendor/App/Partitions/main"];

describe("other apps' folders", () => {
  it.each((Object.keys(HARNESSES) as HarnessId[]).flatMap(harness => (["everywhere", "project"] as const).map(writes => [harness, writes] as const)))(
    "stay whole for %s on macOS (writes %s)", (harness, writes) => {
      const profile = profileOf({ harness, writes });
      for (const area of ["Containers", "Group Containers", "Application Support", "HTTPStorages", "Caches"]) {
        for (const folder of folders.map(name => `/Users/p/Library/${area}/${name}`)) {
          expect([folder, macAllows(profile, "file-clone", folder, true), macAllows(profile, "file-clone", `${folder}/settings.json`)]).toEqual([folder, false, true]);
        }
      }
      for (const folder of [...folders.map(name => `Application Support/${name}`), "HTTPStorages/com.some.app", "Caches/JetBrains", "Caches/JetBrains/IntelliJIdea2026.1", "Caches/Google/AndroidStudio2026.1"]) {
        expect([folder, macAllows(profile, "file-write-unlink", `/Users/p/Library/${folder}`, true)]).toEqual([folder, false]);
      }
      // A package manager's store, copied into the project folder by folder.
      expect(macAllows(profile, "file-clone", "/Users/p/.bun/install/cache/left-pad@1.3.0", true)).toBe(true);
      expect(macAllows(profile, "file-write-unlink", "/Users/p/project/node_modules/x", true)).toBe(true);
    });

  it("leave their files, and the folders inside those of developer tools, to a chat that writes everywhere", () => {
    const profile = profileOf();
    for (const folder of folders) expect([folder, macAllows(profile, "file-write-unlink", `${SUPPORT}/${folder}/settings.json`)]).toEqual([folder, true]);
    for (const cache of ["pip/http-v2", "ms-playwright/chromium-1300", "pypoetry/virtualenvs/x"]) expect([cache, macAllows(profile, "file-write-unlink", `/Users/p/Library/Caches/${cache}`, true)]).toEqual([cache, true]);
    for (const name of MAC_TOOL_FOLDERS) {
      const [inIt, itself, whole] = [["file-write-unlink", "/a/b"], ["file-write-unlink", ""], ["file-clone", "/a/b"]].map(([operation, path]) => macAllows(profile, operation!, `${SUPPORT}/${name}${path}`, true));
      expect([name, inIt, itself, whole]).toEqual([name, true, false, false]);
    }
  });

  it.each(["everywhere", "project"] as const)("are not the chat's own there, or a project the person opened in one (writes %s)", writes => {
    for (const cwd of [`${SUPPORT}/AgenC-chats/oa-1`, `${SUPPORT}/AgenC Worktrees/oa-1`, `${SUPPORT}/Some Editor/Packages/mine`]) {
      const profile = profileOf({ cwd, writes });
      expect([cwd, macAllows(profile, "file-write-unlink", `${cwd}/node_modules/x`, true), macAllows(profile, "file-write-unlink", `${SUPPORT}/Vendor/App`, true)]).toEqual([cwd, true, false]);
    }
    expect(macAllows(profileOf({ cwd: `${SUPPORT}/Some Editor/Packages/mine`, writes }), "file-clone", `${SUPPORT}/Some Editor/Packages/mine/x`, true)).toBe(true);
    // An app's folder itself as the project: its files are written, its folders stay.
    const profile = profileOf({ cwd: `${SUPPORT}/App`, writes });
    expect([macAllows(profile, "file-write-create", `${SUPPORT}/App/x`), macAllows(profile, "file-write-unlink", `${SUPPORT}/App/Partitions`, true)]).toEqual([true, false]);
  });
});

const canSeatbelt = process.platform === "darwin" && existsSync("/usr/bin/sandbox-exec") && existsSync("/usr/bin/perl") &&
  spawnSync("/usr/bin/sandbox-exec", ["-p", "(version 1)(allow default)", "/usr/bin/true"]).status === 0;

/** One system call for each three arguments (what, from, to): clonefileat, renameatx_np (a swap), rename and rmdir. */
const CALLS = `while (my ($do, $from, $to) = splice(@ARGV, 0, 3)) {
  my $done = $do eq "clone" ? syscall(462, -2, $from, -2, $to, 0) == 0 : $do eq "swap" ? syscall(488, -2, $from, -2, $to, 2) == 0 : $do eq "move" ? rename($from, $to) : rmdir($from);
  print $done ? "done" : "refused", "\\n";
}`;

describe.skipIf(!canSeatbelt)("the same in the real macOS wall", () => {
  const FILES = ["Some App/Cookies", "Some App/settings.json", "Some App/themes/dark.json", "Vendor/App/Partitions/main/Cookies", "Vendor/App/Partitions/main/Local Storage/leveldb/1.log",
    "fnm/versions/v26/bin/node", "fnm/other/x"].map(file => `Library/Application Support/${file}`)
    .concat("Library/Containers/com.some.app/Data/x", "Library/Caches/JetBrains/IntelliJIdea2026.1/.port", "Library/HTTPStorages/com.some.app/x", ".bun/install/cache/left-pad@1.3.0/index.js", "project/readme");

  function home() {
    const parent = join(import.meta.dirname, "..", "..", "..", "tmp");
    mkdirSync(parent, { recursive: true });
    const at = realpathSync(mkdtempSync(join(parent, "app-folders-")));
    cleanup.push(at);
    for (const file of FILES) { mkdirSync(dirname(join(at, file)), { recursive: true }); writeFileSync(join(at, file), `FIXTURE ${file}\n`); }
    for (const folder of ["config", "project/empty", "project/node_modules"]) mkdirSync(join(at, folder), { recursive: true });
    return at;
  }
  /** What `program` prints in the wall of a chat in `at`. */
  function run(at: string, of: Partial<ConfinementPlan>, file: string, args: readonly string[]): string {
    const wall: ConfinementPlan = { harness: "claude-code", home: at, cwd: join(at, "project"), userDataPath: join(at, "Library/Application Support/AgenC"), walletSocketDir: join(at, "w"),
      configDir: join(at, "config"), uid: process.getuid!(), ...of };
    const profile = join(at, "config", "agenc-outside-agent.sb");
    const command = seatbeltCommand(wall, { file, args }, profile);
    writeFileSync(profile, command.files[0]!.content, { mode: 0o600 });
    const ran = spawnSync(command.file, [...command.args], { cwd: wall.cwd, encoding: "utf8", timeout: 20_000, env: { PATH: "/usr/bin:/bin", HOME: at } });
    return ran.stdout + ran.stderr;
  }
  const calls = (at: string, of: Partial<ConfinementPlan>, list: ReadonlyArray<readonly [string, string, string?]>): string[] => {
    const support = join(at, "Library/Application Support");
    const path = (name = "") => name.startsWith("~") ? join(at, name.slice(2)) : join(support, name);
    return run(at, of, "/usr/bin/perl", ["-e", CALLS, ...list.flatMap(([what, from, to]) => [what, path(from), path(to)])]).trim().split("\n");
  };
  const intact = (at: string) => { for (const file of FILES) expect([file, readFileSync(join(at, file), "utf8")]).toEqual([file, `FIXTURE ${file}\n`]); };

  it.each([["claude-code", "everywhere"], ["claude-code", "project"], ["codex", "project"]] as const)("keeps them whole and in place for %s (writes %s)", (harness, writes) => {
    const at = home();
    const app = ["Some App", "Vendor/App", "Vendor/App/Partitions/main"];
    const ways: Array<readonly [string, string, string]> = [
      ...app.flatMap((folder, n) => [["clone", folder, `~/project/clone${n}`], ["move", folder, `~/project/moved${n}`], ["swap", folder, "~/project/empty"]] as const),
      ["clone", "~/Library/Containers/com.some.app", "~/project/container"],
      ["move", "~/Library/Caches/JetBrains/IntelliJIdea2026.1", "~/project/ide"], ["move", "~/Library/Caches/JetBrains", "~/project/ides"], ["move", "~/Library/HTTPStorages/com.some.app", "~/project/http"],
      // Nor through the folder of a tool, whose own folders a chat may move.
      ...app.flatMap((folder, n) => [["clone", folder, `fnm/clone${n}`], ["move", folder, `fnm/moved${n}`], ["swap", "fnm/other", folder]] as const),
      ["move", "fnm", "~/project/fnm"],
    ];
    const said = calls(at, { harness, writes }, ways);
    expect(ways.map((way, n) => [...way, said[n]])).toEqual(ways.map(way => [...way, "refused"]));
    intact(at);
  });

  it("follows no link out of a tool's folder", () => {
    const at = home();
    const support = join(at, "Library/Application Support");
    expect(run(at, {}, "/bin/sh", ["-c", `ln -s '../Vendor/App' '${support}/fnm/link' && ln -s Vendor '${support}/pdm' && echo made`])).toBe("made\n");
    expect(calls(at, {}, [["move", "fnm/link/Partitions", "~/project/a"], ["clone", "fnm/link/Partitions", "~/project/b"], ["move", "pdm/App", "~/project/c"], ["swap", "pdm/App", "fnm/other"]]))
      .toEqual(["refused", "refused", "refused", "refused"]);
    intact(at);
  });

  it.each(["everywhere", "project"] as const)("copies files, and a package manager's store folder by folder, as before (writes %s)", writes => {
    const at = home();
    const app = join(at, "Library/Application Support/Some App");
    expect(calls(at, { writes }, [["clone", "Some App/settings.json", "~/project/settings.json"], ["clone", "~/.bun/install/cache/left-pad@1.3.0", "~/project/node_modules/left-pad"],
      ["move", "~/project/node_modules/left-pad", "~/project/node_modules/.left-pad"], ["clone", "~/project/node_modules", "~/project/modules"],
      ["rmdir", "~/project/empty"]])).toEqual(["done", "done", "done", "done", "done"]);
    expect(run(at, { writes }, "/bin/sh", ["-c", `cp -R '${app}/themes' one && cp -cR '${app}/themes' two && cp -c '${app}/settings.json' three && cat one/dark.json two/dark.json three`]))
      .toBe(`${`FIXTURE ${FILES[2]}\n`.repeat(2)}FIXTURE ${FILES[1]}\n`);
  });

  it("lets a chat move and delete folders in a tool's folder, in its own, and files anywhere", () => {
    const at = home();
    mkdirSync(join(at, "Library/Application Support/AgenC-chats/oa-1/build/x"), { recursive: true });
    expect(calls(at, {}, [["move", "fnm/versions/v26", "fnm/versions/v27"], ["move", "Some App/settings.json", "Some App/settings.old"],
      ["move", "fnm/other/x", "fnm/x"], ["rmdir", "fnm/other"]])).toEqual(["done", "done", "done", "done"]);
    for (const writes of ["everywhere", "project"] as const) {
      const [from, to] = writes === "everywhere" ? ["build", "dist"] : ["dist", "build"];
      const own = "AgenC-chats/oa-1";
      expect(calls(at, { writes, cwd: join(at, "Library/Application Support", own) }, [["move", `${own}/${from}`, `${own}/${to}`]])).toEqual(["done"]);
    }
  });
});
