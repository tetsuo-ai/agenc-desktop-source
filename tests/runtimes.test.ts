/**
 * What is on the machine, and what can be put on it.
 *
 * Every probe is injected, because these branches decide whether someone with
 * nothing installed gets a working model or a link to a website, and this has
 * only ever run on a Mac that already had one.
 */
import { describe, expect, it, vi } from "vitest";

// The live runner's PATH comes from daemon/cli, which asks Electron whether this is a packaged app.
vi.mock("electron", () => ({ app: { isPackaged: false } }));

import {
  detectRuntimes,
  HOMEBREW_ENV,
  installRuntime,
  liveRuntimeDeps,
  runtimeInstallOptions,
  servingRuntime,
  type RuntimeDeps,
} from "../src/main/runtimes.js";

/** Nothing installed, nothing serving, no Homebrew. */
const bare: RuntimeDeps = {
  exec: async () => {
    throw new Error("ENOENT");
  },
  fetchOk: async () => false,
  openExternal: async () => {},
};

const probes = (over: Partial<RuntimeDeps> = {}): RuntimeDeps => ({ ...bare, ...over });

/** Only these commands exist. */
const withCommands = (...names: readonly string[]): RuntimeDeps["exec"] =>
  async (command) => {
    if (!names.includes(command)) throw new Error("ENOENT");
    return command === "ollama" ? "ollama version is 0.12.3" : "ok";
  };

describe("what is on this machine", () => {
  it("finds nothing on a bare machine", async () => {
    const runtimes = await detectRuntimes(bare);
    expect(runtimes.every((runtime) => !runtime.installed)).toBe(true);
    expect(servingRuntime(runtimes)).toBeNull();
  });

  it("tells installed apart from serving", async () => {
    // The common case after a reboot: the binary is there, nothing listens.
    const runtimes = await detectRuntimes(probes({ exec: withCommands("ollama") }));
    const ollama = runtimes.find((runtime) => runtime.kind === "ollama");
    expect(ollama?.installed).toBe(true);
    expect(ollama?.serving).toBe(false);
  });

  it("counts a server with no binary on PATH as installed", async () => {
    // The Ollama desktop build serves without putting `ollama` on PATH, and
    // calling that "not installed" would offer to install what is running.
    const runtimes = await detectRuntimes(
      probes({ fetchOk: async (url) => url.includes("11434") }),
    );
    const ollama = runtimes.find((runtime) => runtime.kind === "ollama");
    expect(ollama?.installed).toBe(true);
    expect(ollama?.serving).toBe(true);
  });

  it("reads the version only when something is actually serving", async () => {
    const stopped = await detectRuntimes(probes({ exec: withCommands("ollama") }));
    expect(stopped.find((r) => r.kind === "ollama")?.version).toBeNull();

    const serving = await detectRuntimes(
      probes({ exec: withCommands("ollama"), fetchOk: async (url) => url.includes("11434") }),
    );
    expect(serving.find((r) => r.kind === "ollama")?.version).toBe("0.12.3");
  });

  it("notices LM Studio without offering it", async () => {
    const runtimes = await detectRuntimes(
      probes({ fetchOk: async (url) => url.includes("1234") }),
    );
    expect(runtimes.find((r) => r.kind === "lmstudio")?.serving).toBe(true);
  });
});

describe("what can be installed", () => {
  it("offers Ollama on a bare machine with Homebrew", async () => {
    const deps = probes({ exec: withCommands("brew") });
    const options = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    expect(options.map((option) => option.kind)).toEqual(["ollama"]);
    expect(options[0]?.method).toBe("brew");
    expect(options[0]?.automatic).toBe(true);
  });

  it("does not offer LM Studio, whatever is missing", async () => {
    // Installing it would hand it a picker full of `ollama pull` commands it
    // cannot run. It comes back when the HuggingFace catalogue is trustworthy.
    const deps = probes({ exec: withCommands("brew") });
    const options = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    expect(options.some((option) => option.kind === "lmstudio")).toBe(false);
  });

  it("falls back to the download page without Homebrew", async () => {
    const options = await runtimeInstallOptions(await detectRuntimes(bare), bare);
    expect(options[0]?.method).toBe("download");
    // Not automatic: the flow cannot know when a person finishes an installer.
    expect(options[0]?.automatic).toBe(false);
    expect(options[0]?.url).toMatch(/^https:\/\/ollama\.com/);
  });

  it("offers nothing for a runtime that is already there", async () => {
    const deps = probes({ exec: withCommands("brew", "ollama") });
    const options = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    expect(options).toEqual([]);
  });
});

describe("installing one", () => {
  it("uses the formula, not the cask", async () => {
    // The cask puts an application in /Applications and can want admin
    // rights. The formula is a bottled binary and a server.
    let ran: readonly string[] = [];
    const deps = probes({
      exec: async (command, args) => {
        if (command === "brew" && args[0] === "install") {
          ran = args;
          return "";
        }
        if (command === "brew") return "";
        throw new Error("ENOENT");
      },
    });
    const [option] = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    const result = await installRuntime(option!, deps);
    expect(result.ok).toBe(true);
    expect(ran).toEqual(["install", "ollama"]);
    expect(ran).not.toContain("--cask");
  });

  it("installs with Homebrew's analytics off, the rest of the environment kept", async () => {
    let installEnv: Readonly<Record<string, string>> | undefined;
    const deps = probes({
      exec: async (command, args, _timeoutMs, env) => {
        if (command === "brew" && args[0] === "install") installEnv = env;
        if (command === "brew") return "";
        throw new Error("ENOENT");
      },
    });
    const [option] = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    expect((await installRuntime(option!, deps)).ok).toBe(true);
    expect(installEnv).toEqual({ HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1" });
    // The live runner sets these over the usual environment and keeps the rest.
    process.env.AGENC_RUNTIMES_TEST_KEEP = "kept";
    try {
      const seen = JSON.parse(await liveRuntimeDeps.exec(process.execPath,
        ["-e", "process.stdout.write(JSON.stringify(process.env))"], 10_000, HOMEBREW_ENV)) as Record<string, string>;
      expect(seen).toMatchObject({ HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1", AGENC_RUNTIMES_TEST_KEEP: "kept" });
      expect(seen.PATH).toContain("/usr/bin");
    } finally {
      delete process.env.AGENC_RUNTIMES_TEST_KEEP;
    }
  });

  it("reports what Homebrew said when it fails", async () => {
    const deps = probes({
      exec: async (command, args) => {
        if (command === "brew" && args[0] === "install") {
          throw new Error("Command failed\nError: could not fetch bottle\nfor ollama");
        }
        if (command === "brew") return "";
        throw new Error("ENOENT");
      },
    });
    const [option] = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    const result = await installRuntime(option!, deps);
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toMatch(/could not fetch bottle/);
  });

  it("opens the page and hands over when there is no Homebrew", async () => {
    let opened: string | null = null;
    const deps = probes({ openExternal: async (url) => void (opened = url) });
    const [option] = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    const result = await installRuntime(option!, deps);
    // Not ok: the flow cannot know when a person finishes an installer, and
    // claiming success would send it on to download into nothing.
    expect(result.ok).toBe(false);
    expect(opened).toMatch(/^https:\/\/ollama\.com/);
  });

  it("says so when the page will not open", async () => {
    const deps = probes({
      openExternal: async () => {
        throw new Error("no browser");
      },
    });
    const [option] = await runtimeInstallOptions(await detectRuntimes(deps), deps);
    const result = await installRuntime(option!, deps);
    expect(result.ok === false && result.reason).toMatch(/Could not open/);
  });
});
