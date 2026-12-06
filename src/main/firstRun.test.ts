import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  parseFirstRunCompletionMarker,
  parseFirstRunMarker,
} from "../shared/firstRun.js";
import {
  FirstRunStore,
  hasLegacyDesktopEvidence,
  expandWindowAfterFirstRun,
  mainWindowBoundsForWorkArea,
} from "./firstRun.js";

const temporaryDirectories: string[] = [];

async function temporaryUserData(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "agenc-first-run-test-"));
  temporaryDirectories.push(path);
  return path;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((path) =>
      rm(path, { recursive: true, force: true }),
    ),
  );
});

describe("FirstRunStore", () => {
  it("requires onboarding for a fresh profile", async () => {
    const userDataPath = await temporaryUserData();
    const store = new FirstRunStore({ userDataPath });

    await expect(store.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
    expect(
      parseFirstRunMarker(JSON.parse(await readFile(store.markerPath, "utf8"))),
    ).toEqual({
      schemaVersion: 1,
      status: "pending",
      startedAt: expect.any(String),
    });
  });

  it("writes one versioned atomic marker and completes idempotently", async () => {
    const userDataPath = await temporaryUserData();
    let now = new Date("2026-08-31T10:00:00.000Z");
    const store = new FirstRunStore({ userDataPath, now: () => now });

    await store.state();
    await Promise.all([store.complete(), store.complete()]);
    const firstContents = await readFile(store.markerPath, "utf8");
    const firstMarker = parseFirstRunCompletionMarker(
      JSON.parse(firstContents),
    );
    expect(firstMarker).toEqual({
      schemaVersion: 1,
      status: "completed",
      completedAt: "2026-08-31T10:00:00.000Z",
      source: "onboarding",
    });

    now = new Date("2026-08-31T11:00:00.000Z");
    await store.complete();
    expect(await readFile(store.markerPath, "utf8")).toBe(firstContents);
    expect(await readdir(userDataPath)).toEqual(["first-run.json"]);
    await expect(store.state()).resolves.toEqual({
      needsOnboarding: false,
      forced: false,
    });
  });

  it("ends setup when the person opens the app anyway while Core cannot start", async () => {
    const userDataPath = await temporaryUserData();
    const store = new FirstRunStore({
      userDataPath,
      now: () => new Date("2026-11-18T21:00:00.000Z"),
    });

    await expect(store.state()).resolves.toEqual({ needsOnboarding: true, forced: false });
    await store.openAnyway();

    expect(
      parseFirstRunCompletionMarker(JSON.parse(await readFile(store.markerPath, "utf8"))),
    ).toEqual({
      schemaVersion: 1,
      status: "completed",
      completedAt: "2026-11-18T21:00:00.000Z",
      source: "open-anyway",
    });
    // The next launch opens the app (and its own "Open anyway") instead of setup.
    await expect(new FirstRunStore({ userDataPath }).state()).resolves.toEqual({
      needsOnboarding: false,
      forced: false,
    });
  });

  it("restores pending when runtime readiness is lost during completion", async () => {
    const userDataPath = await temporaryUserData();
    const store = new FirstRunStore({
      userDataPath,
      now: () => new Date("2026-08-31T10:15:00.000Z"),
    });

    await store.complete();
    await store.revokeCompletion();

    expect(
      parseFirstRunMarker(JSON.parse(await readFile(store.markerPath, "utf8"))),
    ).toEqual({
      schemaVersion: 1,
      status: "pending",
      startedAt: "2026-08-31T10:15:00.000Z",
    });
    await expect(store.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
  });

  it("replays onboarding only for the explicit force override", async () => {
    const userDataPath = await temporaryUserData();
    const completedStore = new FirstRunStore({ userDataPath });
    await completedStore.complete();

    const forcedStore = new FirstRunStore({
      userDataPath,
      forceOnboarding: () => true,
    });
    await expect(forcedStore.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: true,
    });
  });

  it("migrates known legacy desktop evidence without onboarding", async () => {
    const userDataPath = await temporaryUserData();
    const localStoragePath = join(userDataPath, "Local Storage", "leveldb");
    await mkdir(localStoragePath, { recursive: true });
    await writeFile(join(localStoragePath, "000003.log"), "desktop state");
    const store = new FirstRunStore({
      userDataPath,
      now: () => new Date("2026-08-31T12:00:00.000Z"),
    });

    await expect(store.state()).resolves.toEqual({
      needsOnboarding: false,
      forced: false,
    });
    const marker = parseFirstRunCompletionMarker(
      JSON.parse(await readFile(store.markerPath, "utf8")),
    );
    expect(marker?.source).toBe("legacy-install");
  });

  it("does not mistake generic Chromium files for desktop use", async () => {
    const userDataPath = await temporaryUserData();
    await writeFile(join(userDataPath, "Preferences"), "{}");
    await mkdir(join(userDataPath, "GPUCache"));
    const store = new FirstRunStore({ userDataPath });

    await expect(store.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
  });

  it("does not call storage created by the current Electron launch legacy", async () => {
    const userDataPath = await temporaryUserData();
    const store = new FirstRunStore({
      userDataPath,
      // Main captures this before app.whenReady() initializes the default
      // Chromium session.
      legacyDesktopEvidenceAtStartup: false,
    });

    const localStoragePath = join(userDataPath, "Local Storage", "leveldb");
    await mkdir(localStoragePath, { recursive: true });
    await writeFile(join(localStoragePath, "000003.log"), "current launch");

    await expect(store.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
    expect(
      parseFirstRunMarker(JSON.parse(await readFile(store.markerPath, "utf8"))),
    ).toEqual({
      schemaVersion: 1,
      status: "pending",
      startedAt: expect.any(String),
    });
  });

  it("persists pending so a later process does not call current storage legacy", async () => {
    const userDataPath = await temporaryUserData();
    const store = new FirstRunStore({ userDataPath });
    await expect(store.state()).resolves.toMatchObject({
      needsOnboarding: true,
    });

    const localStoragePath = join(userDataPath, "Local Storage", "leveldb");
    await mkdir(localStoragePath, { recursive: true });
    await writeFile(join(localStoragePath, "000003.log"), "current launch");

    const restartedStore = new FirstRunStore({ userDataPath });
    await expect(restartedStore.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
  });

  it("does not bless a corrupt marker through legacy evidence", async () => {
    const userDataPath = await temporaryUserData();
    await writeFile(join(userDataPath, "first-run.json"), "not json");
    await mkdir(join(userDataPath, "recordings"));
    await writeFile(join(userDataPath, "recordings", "voice.m4a"), "audio");
    const store = new FirstRunStore({ userDataPath });

    await expect(store.state()).resolves.toEqual({
      needsOnboarding: true,
      forced: false,
    });
  });
});

describe("first-run window transition", () => {
  it("centers and clamps the regular size to the display work area", () => {
    expect(
      mainWindowBoundsForWorkArea({
        x: -1200,
        y: 20,
        width: 1200,
        height: 760,
      }),
    ).toEqual({ x: -1200, y: 20, width: 1200, height: 760 });

    expect(
      mainWindowBoundsForWorkArea({
        x: 0,
        y: 25,
        width: 1920,
        height: 1080,
      }),
    ).toEqual({ x: 270, y: 115, width: 1380, height: 900 });
  });

  it("relaxes the compact minimum, expands, then restores the main minimum", () => {
    const calls: unknown[] = [];
    expandWindowAfterFirstRun(
      {
        setBounds: (bounds, animate) => calls.push(["bounds", bounds, animate]),
        setMinimumSize: (width, height) =>
          calls.push(["minimum", width, height]),
      },
      { x: 0, y: 0, width: 1200, height: 800 },
    );

    expect(calls).toEqual([
      ["minimum", 0, 0],
      ["bounds", { x: 0, y: 0, width: 1200, height: 800 }, true],
      ["minimum", 960, 600],
    ]);
  });
});

describe("what counts as having used this profile before", () => {
  it("does not count an empty provider map", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    writeFileSync(join(root, "provider-keys.json"), "{}");
    expect(hasLegacyDesktopEvidence(root)).toBe(false);
  });

  it("does not count provider content it cannot read", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    writeFileSync(join(root, "provider-keys.json"), "not json at all");
    expect(hasLegacyDesktopEvidence(root)).toBe(false);
  });

  it("counts a provider map with a record in it", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    writeFileSync(join(root, "provider-keys.json"), JSON.stringify({ deepseek: "x" }));
    expect(hasLegacyDesktopEvidence(root)).toBe(true);
  });

  it("does not count the lock a database leaves behind on first open", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    const leveldb = join(root, "Local Storage", "leveldb");
    mkdirSync(leveldb, { recursive: true });
    writeFileSync(join(leveldb, "LOCK"), "");
    expect(hasLegacyDesktopEvidence(root)).toBe(false);
  });

  it("counts what the app actually stored there", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    const leveldb = join(root, "Local Storage", "leveldb");
    mkdirSync(leveldb, { recursive: true });
    writeFileSync(join(leveldb, "LOCK"), "");
    writeFileSync(join(leveldb, "000003.log"), "some saved state");
    expect(hasLegacyDesktopEvidence(root)).toBe(true);
  });

  it("counts a saved attachment", () => {
    const root = mkdtempSync(join(tmpdir(), "agenc-first-run-"));
    mkdirSync(join(root, "attachments"), { recursive: true });
    writeFileSync(join(root, "attachments", "note.txt"), "kept");
    expect(hasLegacyDesktopEvidence(root)).toBe(true);
  });
});
