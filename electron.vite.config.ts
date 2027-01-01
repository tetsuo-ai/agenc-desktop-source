import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isAbsolute, join, relative, resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin, Rollup } from "vite";

import { messagesPilot, excludeMessages } from "./scripts/messages-pilot.js";
import { readPins } from "./scripts/build-job-room.mjs";
import { buildSwitchesRecord, planDefine, planPaidJobsOn, testCdpEnabled } from "./scripts/plan-paid-jobs.mjs";

/** Stylesheet sources: one that another stylesheet @imports is inlined, never a module of the bundle. */
const STYLE_SOURCE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/i;

/**
 * Writes bundled-packages.json beside one target's output: every npm package whose code, styles or
 * files the build put there, and the SHA-256 of each file it wrote. scripts/write-legal-notices.mjs
 * lists their licenses in THIRD-PARTY-LICENSES.txt and refuses a record that does not match the
 * files beside it. A worker is bundled by a build of its own; its packages count for its target.
 */
function bundledPackages(): { readonly plugin: Plugin; readonly worker: Plugin } {
  const project = realpathSync(__dirname);
  let root = project;
  const packages = new Set<string>();
  const outside = new Set<string>();
  const virtual = new Set<string>();
  const add = (file: string, base: string): void => {
    const path = resolve(base, file).replace(/\\/g, "/");
    const at = path.lastIndexOf("/node_modules/");
    if (at === -1) {
      const inProject = relative(project, path);
      if (inProject.startsWith("..") || isAbsolute(inProject)) outside.add(path);
      return;
    }
    const [first = "", second = ""] = path.slice(at + "/node_modules/".length).split("/");
    const name = first.startsWith("@") ? `${first}/${second}` : first;
    packages.add(relative(project, `${path.slice(0, at)}/node_modules/${name}`).replace(/\\/g, "/"));
  };
  const collect = (context: Rollup.PluginContext, bundle: Rollup.OutputBundle): void => {
    for (const id of context.getModuleIds()) {
      const info = context.getModuleInfo(id);
      if (info === null || info.isExternal || info.isIncluded !== true) continue;
      const path = id.replace(/^\0/, "").replace(/\?.*$/s, "");
      if (isAbsolute(path)) add(path, project);
      else virtual.add(path);
    }
    for (const file of context.getWatchFiles()) {
      const path = file.replace(/\?.*$/s, "");
      if (STYLE_SOURCE.test(path) && isAbsolute(path)) add(path, project);
    }
    for (const item of Object.values(bundle)) {
      if (item.type === "asset") for (const original of item.originalFileNames) add(original, root);
    }
  };
  return {
    plugin: {
      name: "agenc:bundled-packages",
      apply: "build",
      enforce: "post",
      configResolved(config) {
        root = config.root;
      },
      buildStart() {
        packages.clear();
        outside.clear();
        virtual.clear();
      },
      writeBundle(output, bundle) {
        collect(this, bundle);
        if (output.dir === undefined) throw new Error("bundled-packages: the build has no output folder");
        const files: Record<string, string> = {};
        const assets: Record<string, string[]> = {};
        for (const fileName of Object.keys(bundle).sort()) {
          files[fileName] = createHash("sha256").update(readFileSync(join(output.dir, fileName))).digest("hex");
          const item = bundle[fileName];
          if (item?.type === "asset" && item.originalFileNames.length > 0) {
            assets[fileName] = item.originalFileNames.map((original) => relative(project, resolve(root, original)).replace(/\\/g, "/")).sort();
          }
        }
        const record = { schemaVersion: 1, packages: [...packages].sort(), virtual: [...virtual].sort(), outside: [...outside].sort(), assets, files };
        writeFileSync(join(output.dir, "bundled-packages.json"), `${JSON.stringify(record, null, 2)}\n`);
      },
    },
    worker: {
      name: "agenc:bundled-packages-worker",
      generateBundle(_output, bundle) {
        collect(this, bundle);
      },
    },
  };
}

// Vite normally builds on the target machine. Windows and snap also build on Linux.
const modeIndex = process.argv.indexOf("--mode");
const mode = modeIndex < 0 ? undefined : process.argv[modeIndex + 1];
const target = mode && ["win32-x64", "snap", "darwin-x64"].includes(mode) ? mode : `${process.platform}-${process.arch}`;
const { messagesRelease } = createRequire(import.meta.url)("./scripts/stage-messages-helper.mjs");
const release = messagesRelease(__dirname, target, console.log);
const pilot = !release && process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1" ? messagesPilot(__dirname) : null;
const messages = release ?? pilot;
const standardBuild = !messages && excludeMessages;
const main = bundledPackages();
const preload = bundledPackages();
const renderer = bundledPackages();

// The main process rehearses services in the job room too, so it carries the same
// pinned system files as the job room program (scripts/build-job-room.mjs).
const { pins: jobRoomPins } = readPins();
// ESM-only packages that Electron's require() cannot load: bundle them into main.
const bundledEsm = ["@noble/curves", "@noble/hashes", "jose"];
// Whether the ChatGPT plan takes paid jobs: on, unless a throwaway test build sets AGENC_CODEX_PLAN_PAID_JOBS=0.
const planOn = planPaidJobsOn();
const testCdp = testCdpEnabled();
const planPaidJobs = planDefine(planOn);

// The dev launcher and the installer both use this bridge with the catalog from this build.
function marketBridge(): Plugin {
  return {
    name: "agenc:market-bridge",
    generateBundle() {
      const generator = join(__dirname, "scripts/update-market-tool-catalog.mjs");
      this.addWatchFile(generator);
      for (const name of ["market-bridge.mjs", "paired-client.mjs", "purchase-intent.mjs"]) {
        const path = join(__dirname, "src/main/outsideAgents", name);
        this.addWatchFile(path);
        this.emitFile({ type: "asset", fileName: `outside-agents/${name}`, source: readFileSync(path) });
      }
      const catalog = execFileSync(process.execPath, [generator, "--stdout"], {
        env: { ...process.env, AGENC_CODEX_PLAN_PAID_JOBS: planOn ? "1" : "0" },
      });
      this.emitFile({ type: "asset", fileName: "outside-agents/market-tools.json", source: catalog });
      // extraResources live outside app.asar. Keep their catalog digest with the compiled main.
      this.emitFile({ type: "asset", fileName: "market-tools.sha256", source: createHash("sha256").update(catalog).digest("hex") });
    },
  };
}

export default defineConfig({
  main: {
    // buildSwitchesRecord writes out/main/build-switches.json, which packaging reads (scripts/plan-paid-jobs.mjs).
    plugins: [externalizeDepsPlugin({ exclude: bundledEsm }), buildSwitchesRecord(planOn, testCdp), marketBridge(), pilot?.plugin ?? standardBuild, main.plugin],
    define: {
      __TOR_PIN__: JSON.stringify(release?.tor ?? null),
      __ARC_PINS__: JSON.stringify(messages?.pins ?? null),
      __MESSAGES_RELEASE__: JSON.stringify(!!release),
      __AGENC_TEST_CDP__: JSON.stringify(testCdp),
      __MESSAGES_TEST_COPY__: JSON.stringify(process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1"),
      __JOB_ROOM_PINS__: JSON.stringify(jobRoomPins),
      ...planPaidJobs,
    },
    build: {
      outDir: "out/main",
      rollupOptions: {
        input: {
          index: "src/main/index.ts",
          linkPreviewWorker: "src/main/linkPreviewWorker.mjs",
          codexConfigWorker: "src/main/market/hostLogin/codexConfigWorker.mjs",
        },
      },
    },
    resolve: {
      // The SDK ships ESM only; rollup handles the interop at bundle time.
      mainFields: ["module", "main"],
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: bundledEsm }), standardBuild, preload.plugin],
    define: { ...planPaidJobs, __MESSAGES_PILOT__: JSON.stringify(!!messages) },
    build: {
      outDir: "out/preload",
      rollupOptions: {
        input: { index: "src/preload/index.ts", ...(messages && { messages: "src/preload/messages.ts" }) },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    plugins: [react(), buildSwitchesRecord(planOn, testCdp), standardBuild, renderer.plugin],
    define: { ...planPaidJobs, __MESSAGES_TEST_COPY__: JSON.stringify(process.env.AGENC_ALLOW_NON_MAIN_BUILD === "1") },
    worker: { plugins: () => [renderer.worker] },
    build: {
      outDir: "out/renderer",
      rollupOptions: {
        input: { index: join(__dirname, "src/renderer/index.html"), ...(messages && { messages: join(__dirname, "src/renderer/messages.html") }) },
      },
    },
  },
});
