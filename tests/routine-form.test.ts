import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { Routine } from "../src/shared/routines.js";
import {
  createInputFromDraft,
  draftForRoutine,
  inputFromDraft,
  ROUTINE_TEMPLATES,
  modelKey,
  routinePermissionLabel,
  routinePermissionOptions,
  scheduleFromDraft,
  validCronSyntax,
} from "../src/renderer/src/components/routines/routineForm.js";

function savedRoutine(expression: string): Routine {
  return {
    id: "routine-example", name: "Review", description: "", instructions: "Inspect files",
    cwd: "/project", schedule: { kind: "cron", expression }, provider: "openai", model: "saved-model",
    permissionMode: "plan", enabled: false, notifyOnCompletion: false,
    createdAt: "2026-09-06T00:00:00.000Z", updatedAt: "2026-09-06T00:00:00.000Z",
    nextRunAt: null, lastRun: null,
  };
}

describe("routine form schedule and authority input", () => {
  it("uses the app model for new routines and repairs a legacy unset model on edit", () => {
    const defaults = { provider: "ollama", model: "qwen2.5:0.5b" };
    const newDraft = draftForRoutine("/project", undefined, defaults);
    expect(createInputFromDraft({ ...newDraft, name: "Check", instructions: "Say hello." }))
      .toMatchObject(defaults);

    const legacy = { ...savedRoutine("0 9 * * *"), provider: undefined, model: undefined };
    expect(inputFromDraft(draftForRoutine("/project", legacy, defaults))).toMatchObject(defaults);
    expect(inputFromDraft(draftForRoutine("/project", savedRoutine("0 9 * * *"), defaults)))
      .toMatchObject({ provider: "openai", model: "saved-model" });
  });

  it.each([
    ["manual", { kind: "manual" }],
    ["hourly", { kind: "cron", expression: "17 * * * *" }],
    ["daily", { kind: "cron", expression: "35 14 * * *" }],
    ["weekdays", { kind: "cron", expression: "35 14 * * 1-5" }],
    ["weekly", { kind: "cron", expression: "35 14 * * 4" }],
    ["custom", { kind: "cron", expression: "*/10 8-18 * * 1,3,5" }],
  ] as const)("maps the %s preset to Core's exact schedule", (preset, expected) => {
    expect(scheduleFromDraft({
      ...draftForRoutine("/project"), preset, time: "14:35", minute: "17", day: "4", cron: "*/10 8-18 * * 1,3,5",
    })).toEqual(expected);
  });

  it.each([
    ["17 * * * *", "hourly"], ["35 14 * * *", "daily"],
    ["35 14 * * 1-5", "weekdays"], ["35 14 * * 4", "weekly"],
    ["*/10 8-18 * * 1,3,5", "custom"],
  ] as const)("preserves the saved %s schedule while editing", (expression, preset) => {
    const draft = draftForRoutine("/different-project", savedRoutine(expression));
    expect(draft.preset).toBe(preset);
    expect(scheduleFromDraft(draft)).toEqual({ kind: "cron", expression });
    expect(draft.cwd).toBe("/project");
    expect(draft.enabled).toBe(false);
    expect(draft.notifyOnCompletion).toBe(false);
    expect(draft.modelChoice).toBe(modelKey("openai", "saved-model"));
  });

  it.each(["* * * * * *", "60 * * * *", "0 24 * * *", "0 9 0 * *", "0 9 * 13 *", "0 9 * * 8", "*/0 * * * *", "0 9 * * MON", "0 9 * * 5-1", "5/2 * * * *"])(
    "rejects unsupported or invalid cron syntax: %s", expression => expect(validCronSyntax(expression)).toBe(false),
  );

  it("lets a finished routine run be replied to", async () => {
    // The send handler refused every routine session outright, which was
    // invisible while those sessions had no composer. With one, the box took
    // text, enabled its send button and dropped the message. The guard has to
    // key on the run still being in flight, not on the session being a
    // routine's at all.
    const app = await readFile(
      resolve(import.meta.dirname, "../src/renderer/src/App.tsx"),
      "utf8",
    );
    expect(app).not.toMatch(
      /if \(routineSessionMetaRef\.current\[sessionId\]\?\.routineId\) return false;/,
    );
    expect(app).toMatch(
      /routineSessionMetaRef\.current\[sessionId\]\?\.routineId &&\s*\n\s*sessionIsBusy\(stateRef\.current, sessionId\)/,
    );
  });

  it("offers only templates a run with nobody attached can finish", () => {
    // gh is not on the sandbox PATH and the sandbox resolves no DNS, so the
    // three GitHub templates could never complete. A template that always
    // fails teaches the operator the feature is broken.
    expect(ROUTINE_TEMPLATES).toHaveLength(5);
    const names = ROUTINE_TEMPLATES.map(({ name }) => name);
    expect(names).toEqual([
      "Code briefing",
      "Repository health",
      "Dependency check",
      "Release notes draft",
      "Documentation check",
    ]);
    for (const template of ROUTINE_TEMPLATES) {
      expect(template.instructions, template.name).not.toMatch(/\bgh\b|GitHub CLI/i);
    }
  });

  it("keeps every template within what an unattended run may actually do", () => {
    // A scheduled run has no approver, so it may read this project and nothing
    // else. A template that tells the model to run the test suite or hit the
    // network sends it into a wall of refusals it cannot get past.
    const forbidden = /\b(npm (install|test|audit|outdated|run)|yarn |pnpm |pip install|make |cargo (build|test)|curl |wget )/i;
    for (const template of ROUTINE_TEMPLATES) {
      expect(template.instructions, template.name).not.toMatch(forbidden);
      expect(template.instructions, template.name).toMatch(/do not/i);
    }
  });

  it("guides release notes through separate read-only Git calls and a discovered tag", () => {
    // A live run chained its tag/log reads with && and a pipe. The unattended
    // grant refused that compound command, failing the run even after the
    // model recovered. Keep the shipped prompt explicit about this boundary.
    const template = ROUTINE_TEMPLATES.find(({ icon }) => icon === "release-notes")!;
    const { instructions } = createInputFromDraft({ ...draftForRoutine("/project"), ...template });
    expect(instructions).toMatch(/one simple read-only git command per tool call/i);
    expect(instructions).toMatch(/do not use &&, \|\|, semicolons, pipes, redirects, shell wrappers, shell variables or command substitutions/i);
    expect(instructions).toMatch(/first run `git tag --sort=-creatordate`/i);
    expect(instructions).toMatch(/separate call.*git log.*actual tag name from that output/i);
    expect(instructions).toMatch(/if no release tag exists.*last 20 commits.*`git log --oneline -20`/i);
    expect(instructions).toMatch(/do not fetch, publish, tag or change files/i);
    // Every copyable command remains a single Git inspection, with no shell
    // composition or fixed release version that would become stale.
    const commands = [...instructions.matchAll(/`([^`]+)`/g)].map(([, command]) => command!);
    expect(commands).toHaveLength(3);
    for (const command of commands) {
      expect(command).toMatch(/^git (tag|log) /);
      expect(command).not.toMatch(/[&|;<>$`\n]|\bv\d+\.\d+/);
    }
  });

  it("uses read-only defaults and explicitly clears saved provider/model overrides", () => {
    const draft = draftForRoutine(" /project ");
    // "default" is the read-only mode for a routine: the grant auto-approves
    // reads of the project and refuses the rest. Plan mode cannot finish
    // unattended, so a stored plan routine opens as this too.
    expect(draft.permissionMode).toBe("default");
    expect(
      draftForRoutine("/p", { ...savedRoutine("0 9 * * *"), permissionMode: "plan" }).permissionMode,
    ).toBe("default");
    const input = inputFromDraft({ ...draft, name: " Review ", instructions: " Inspect ", modelChoice: "" });
    expect(input).toMatchObject({ name: "Review", instructions: "Inspect", cwd: "/project", provider: "", model: "", permissionMode: "default" });
    expect(input).not.toHaveProperty("runtimeOptions");
    expect(input).not.toHaveProperty("envOverrides");
  });

  it("opens a routine in its own mode, and a stored plan routine in the read-only mode that can finish", () => {
    for (const permissionMode of ["default", "acceptEdits", "bypassPermissions"] as const) {
      expect(draftForRoutine("/p", { ...savedRoutine("0 9 * * *"), permissionMode }).permissionMode).toBe(permissionMode);
    }
    expect(draftForRoutine("/p", { ...savedRoutine("0 9 * * *"), permissionMode: "plan" }).permissionMode).toBe("default");
    const draft = { ...draftForRoutine("/project"), name: "Tick", instructions: "Append the time.", permissionMode: "bypassPermissions" as const };
    expect(inputFromDraft(draft).permissionMode).toBe("bypassPermissions");
    expect(createInputFromDraft(draft).permissionMode).toBe("bypassPermissions");
  });

  it("offers every mode the connected Core runs, except plan, which cannot finish unattended", () => {
    const all = ["default", "plan", "acceptEdits", "bypassPermissions"] as const;
    expect(routinePermissionOptions(all).map(option => option.value)).toEqual(["default", "acceptEdits", "bypassPermissions"]);
    // An older Core that runs routines read-only offers nothing wider.
    expect(routinePermissionOptions(["default", "plan"]).map(option => option.value)).toEqual(["default"]);
    expect(all.map(routinePermissionLabel)).toEqual(["read-only", "plan", "auto edits", "bypass"]);
    for (const option of routinePermissionOptions(all)) {
      expect(`${option.label} ${option.description}`).not.toMatch(/\u2014|\u2013/u);
      expect(option.description.length).toBeGreaterThan(20);
    }
  });

  it("omits the model override on create instead of sending it empty", () => {
    // Core's ingress accepts provider and model only when absent or non-empty.
    // inputFromDraft sends "" to mean "clear the saved override", which is what
    // an update needs and what a create has nothing to do with: sending it
    // refused every routine created without an explicit model, which is the
    // default and every template.
    const draft = { ...draftForRoutine("/project"), name: "Review", instructions: "Inspect" };
    const created = createInputFromDraft(draft);
    expect(created).not.toHaveProperty("provider");
    expect(created).not.toHaveProperty("model");
    expect(created).toMatchObject({ name: "Review", instructions: "Inspect", cwd: "/project" });
    // Update keeps the empty string, because there it means something.
    expect(inputFromDraft(draft)).toMatchObject({ provider: "", model: "" });
  });

  it("keeps a chosen model on create, and drops only the half that is empty", () => {
    const draft = { ...draftForRoutine("/project"), name: "Review", instructions: "Inspect" };
    expect(createInputFromDraft({ ...draft, modelChoice: modelKey("grok", "grok-4.6") }))
      .toMatchObject({ provider: "grok", model: "grok-4.6" });
    // A routine saved without a provider still names a model.
    const half = createInputFromDraft({ ...draft, modelChoice: modelKey("", "saved-model") });
    expect(half).toMatchObject({ model: "saved-model" });
    expect(half).not.toHaveProperty("provider");
  });

  it("rejects incomplete fields and out-of-range local time controls before IPC", () => {
    const draft = { ...draftForRoutine("/project"), name: "Review", instructions: "Inspect" };
    expect(() => inputFromDraft({ ...draft, name: " " })).toThrow("name");
    expect(() => inputFromDraft({ ...draft, instructions: " " })).toThrow("instructions");
    expect(() => inputFromDraft({ ...draft, cwd: " " })).toThrow("folder");
    expect(() => scheduleFromDraft({ ...draft, preset: "hourly", minute: "60" })).toThrow("minute");
    expect(() => scheduleFromDraft({ ...draft, preset: "daily", time: "24:01" })).toThrow("time");
    expect(() => scheduleFromDraft({ ...draft, preset: "weekly", day: "7" })).toThrow("weekday");
  });
});
