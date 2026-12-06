import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { parseRoutineCreate, parseRoutineUpdate } from "../src/main/daemon/routines.js";
import { ROUTINE_TEMPLATES } from "../src/renderer/src/components/routines/routineForm.js";

/** The offered set is the contract; the count follows it. */
const ROUTINE_TEMPLATE_COUNT = ROUTINE_TEMPLATES.length;

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;
interface HarnessResult {
  checks: string[];
  notificationChecks: string[];
  inspectionChecks: string[];
  themes: { theme: string; width: number; scrollWidth: number; editorWidth: number; editorScrollWidth: number; descriptionWidth: number; color: string; templateIcons: { name: string; width: number; height: number; color: string; titleColor: string; contained: boolean }[] }[];
  reducedMotion: { matches: boolean; buttonTransition: string; toggleTransition: string };
  ipcCalls: { method: string; params: unknown }[];
}

async function runHarness(): Promise<HarnessResult> {
  const dir = await mkdtemp(join(tmpdir(), "agenc-routines-pane-"));
  const profile = join(dir, "profile");
  try {
    await build({
      stdin: {
        resolveDir: repoRoot, sourcefile: "routine-harness.jsx", loader: "jsx",
        contents: String.raw`
          import React from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { RoutinesPane } from "./src/renderer/src/components/routines/RoutinesPane.tsx";
          import { ROUTINE_TEMPLATES } from "./src/renderer/src/components/routines/routineForm.ts";
          import { useRoutineNotifications } from "./src/renderer/src/components/routines/useRoutineNotifications.ts";
          import { SessionView } from "./src/renderer/src/components/SessionView.tsx";
          const checks = [];
          const check = (condition, message) => { if (!condition) throw Error(message); checks.push(message); };
          const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
          const settle = async () => { await wait(0); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); };
          const until = async (condition, label) => {
            for (let i = 0; i < 120; i++) { if (condition()) return; await wait(10); }
            throw Error("Timed out: " + label + "\n" + document.body.textContent);
          };
          const all = selector => Array.from(document.querySelectorAll(selector));
          const button = (text, scope = document) => Array.from(scope.querySelectorAll("button")).find(node => node.textContent.trim() === text);
          const click = async node => { if (!node) throw Error("Missing click target after: " + (checks[checks.length - 1] ?? "start")); node.click(); await settle(); };
          const clickText = (text, scope) => click(button(text, scope));
          const input = async (selector, value) => {
            const node = document.querySelector(selector);
            if (!node) throw Error("Missing input " + selector);
            const prototype = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            Object.getOwnPropertyDescriptor(prototype, "value").set.call(node, value);
            node.dispatchEvent(new Event("input", { bubbles: true }));
            node.dispatchEvent(new Event("change", { bubbles: true }));
            await settle();
          };
          const choose = async (label, option) => {
            await click(document.querySelector('button[aria-label="' + label + '"]'));
            const node = all('[role="option"]').find(node => node.querySelector(".select-option-label")?.textContent === option);
            await click(node);
          };
          let records = [], runRecords = [], calls = [], opened = [], listeners = new Set();
          let unavailable = false, failure = "", revision = 0, mounting = 0, savedEditor = null;
          const copy = value => JSON.parse(JSON.stringify(value));
          const record = (method, params) => { calls.push({ method, params: copy(params ?? {}) }); if (failure === method) { failure = ""; throw Error("Core rejected " + method); } };
          const caps = { version: 1, available: true, scheduleKinds: ["manual", "cron"], permissionModes: ["default", "plan", "acceptEdits", "bypassPermissions"], timezone: "Europe/Berlin", executionMode: "local", maxRoutines: 100, maxRunsPerRoutine: 50 };
          const now = () => new Date(Date.UTC(2026, 8, 6, 12, 0, ++revision)).toISOString();
          window.agenc = {
            async routineCapabilities() { if (unavailable) throw Error("Core is offline"); return caps; },
            async routineList() { return { routines: copy(records) }; },
            async routineCreate(params) {
              record("create", params);
              const createdAt = now();
              const routine = { ...params, id: "routine-" + revision, createdAt, updatedAt: createdAt, nextRunAt: params.schedule.kind === "cron" ? "2026-09-07T07:00:00.000Z" : null, lastRun: null };
              records.push(routine); return { routine: copy(routine) };
            },
            async routineUpdate(params) {
              record("update", params);
              const index = records.findIndex(routine => routine.id === params.id);
              if (records[index].updatedAt !== params.expectedUpdatedAt) throw Error("Routine changed; refresh before saving");
              records[index] = { ...records[index], ...params.patch, updatedAt: now() };
              return { routine: copy(records[index]) };
            },
            async routineRun(params) {
              record("run", params);
              const run = { id: "run-" + revision, routineId: params.id, status: "waiting_permission", trigger: "manual", startedAt: now(), finishedAt: null, agentId: "agent-one", sessionId: "session-one", coreRunId: "agent-one", error: null };
              runRecords = [run]; records = records.map(routine => routine.id === params.id ? { ...routine, lastRun: run } : routine);
              return { run: copy(run) };
            },
            async routineRuns(params) { record("history", params); return { runs: copy(runRecords.filter(run => run.routineId === params.id)) }; },
            async routineCancel(params) {
              record("cancel", params);
              runRecords = runRecords.map(run => run.id === params.runId ? { ...run, status: "cancelled", finishedAt: now() } : run);
              records = records.map(routine => ({ ...routine, lastRun: runRecords.find(run => run.routineId === routine.id) ?? null }));
              return { run: copy(runRecords[0]) };
            },
            async routineDelete(params) { record("delete", params); records = records.filter(routine => routine.id !== params.id); runRecords = []; return { deleted: true }; },
            async pickDirectory() { record("directory"); return "/workspace/selected"; },
            async trustWorkspace(cwd) { record("trust", { cwd }); return true; },
            onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
          };
          const root = createRoot(document.getElementById("root"));
          const appModel = { provider: "openai", model: "test-model", label: "Test model · OpenAI" };
          const otherModel = { provider: "ollama", model: "local-model", label: "Local model · Ollama" };
          let hasModels = true;
          let modelChoiceRequests = 0;
          const chooseModel = () => { modelChoiceRequests++; };
          async function render(restoreEditor = false) {
            flushSync(() => root.render(<div id="shell"><RoutinesPane key={++mounting} cwd="/workspace/project" initialEditor={restoreEditor ? savedEditor : null} onEditorChange={value => { savedEditor = value; }} notificationsEnabled={false} models={hasModels ? [appModel, otherModel] : []} defaultModel={hasModels ? appModel : null} onChooseModel={chooseModel} onOpenSession={async (routine, run) => { opened.push({ routineId: routine.id, sessionId: run.sessionId }); }} /></div>));
            await until(() => !document.body.textContent.includes("Loading routines…"), "initial routines"); await settle();
          }
          // The sidebar's Routines pressed while the pane is open: the same pane, a new press.
          let presses = 0;
          async function pressSidebarRoutines() {
            flushSync(() => root.render(<div id="shell"><RoutinesPane key={mounting} cwd="/workspace/project" initialEditor={null} onEditorChange={value => { savedEditor = value; }} notificationsEnabled={false} models={hasModels ? [appModel, otherModel] : []} defaultModel={hasModels ? appModel : null} onChooseModel={chooseModel} onOpenSession={async (routine, run) => { opened.push({ routineId: routine.id, sessionId: run.sessionId }); }} listRequest={++presses} /></div>));
            await settle();
          }
          // Row actions live behind the row's menu now, so the harness opens it
          // the way a person would instead of clicking five inline buttons.
          const openRowMenu = async (index = 0) => {
            await click(all(".routine-card")[index].querySelector(".routine-row-menu-btn"));
            return document.querySelector(".routine-row-menu");
          };
          const rowAction = async (label, index = 0) => {
            const menu = await openRowMenu(index);
            await clickText(label, menu);
          };
          const rowMenuHas = async (label, index = 0) => {
            const menu = await openRowMenu(index);
            const present = !!button(label, menu);
            await click(document.querySelector(".routine-row-menu-scrim"));
            return present;
          };
          const rowMenuDisabled = async (label, index = 0) => {
            const menu = await openRowMenu(index);
            const disabled = button(label, menu)?.disabled === true;
            await click(document.querySelector(".routine-row-menu-scrim"));
            return disabled;
          };
          async function newEditor() { await click(all(".routines-header button").find(node => node.textContent.includes("New routine"))); }
          async function leaveEditor() { await clickText("Cancel", document.querySelector(".routine-form-actions")); }
          const callCount = method => calls.filter(call => call.method === method).length;
          const lastCall = method => calls.filter(call => call.method === method).at(-1);
          const editorInput = '.routine-editor input[placeholder="daily-code-review"]';

          window.__ROUTINES = {
            async readOnlySession() {
              const assertions = [];
              let mutations = 0, openedRoutines = 0;
              const assert = (condition, message) => { if (!condition) throw Error(message); assertions.push(message); };
              const forbidden = () => { mutations++; return true; };
              const session = { sessionId: "routine-inspection", agentId: "routine-agent", cwd: "/workspace/project", model: "test-model" };
              const items = [
                { kind: "user", id: "failed-routine-prompt", text: "Inspect this project", delivery: "failed" },
                { kind: "error", id: "routine-error", text: "An execution error" },
              ];
              const show = async running => {
                flushSync(() => root.render(<div className="session-view"><SessionView
                  session={session} items={items} running={running} model="test-model" daemonOffline={false}
                  readOnly queued={[]} onQueueSteer={forbidden} onQueueEdit={forbidden} onQueueRemove={forbidden}
                  onQueueSideChat={forbidden} onQueueDisable={forbidden} onQueueReorder={forbidden}
                  onSend={forbidden} onRetry={forbidden} onStop={forbidden} onOpenModelPicker={forbidden}
                  onOpenRoutines={() => { openedRoutines++; }}
                /></div>));
                await settle();
              };
              await show(false);
              assert(document.querySelector(".transcript").textContent.includes("Inspect this project"), "routine inspection renders its retained transcript");
              // A finished run leaves an ordinary conversation behind, so it
              // gets the ordinary composer and can be asked follow-up
              // questions. Nothing is bolted on top of it.
              assert(!!document.querySelector("textarea"), "a finished routine run can be replied to");
              assert(!document.querySelector(".routine-session-footer"), "a finished routine run carries no extra strip");
              assert(mutations === 0, "opening a finished run mutates nothing on its own");
              // While the run is in flight the scheduler owns the session, so
              // there is nothing to type into.
              await show(true);
              assert(!document.querySelector("textarea"), "a live routine run keeps scheduler ownership");
              assert(mutations === 0, "inspecting a live run mutates nothing");
              return assertions;
            },
            async notifications() {
              const assertions = [];
              const assert = (condition, message) => { if (!condition) throw Error(message); assertions.push(message); };
              const notices = [], clicks = [];
              let focused = false, focusCalls = 0, getCalls = 0, getHandler;
              const actualFocus = document.hasFocus.bind(document);
              const actualWindowFocus = window.focus.bind(window);
              const actualNotification = window.Notification;
              document.hasFocus = () => focused;
              window.focus = () => { focusCalls++; };
              window.Notification = class {
                constructor(title, options) { this.title = title; this.options = options; this.closed = false; this.onclick = null; notices.push(this); }
                close() { this.closed = true; }
              };
              window.agenc.routineGet = async params => { getCalls++; return getHandler(params); };
              const sample = (id, status, notify = true) => ({
                routine: { id: "notification-routine", name: "Review project", notifyOnCompletion: notify,
                  lastRun: { id, sessionId: "notification-session", status } },
              });
              const emit = (reason = "run") => listeners.forEach(listener => listener({ kind: "routine-updated", id: "notification-routine", reason }));
              function Notifications({ enabled, callbackVersion }) {
                useRoutineNotifications(enabled, async (routine, run) => { clicks.push({ callbackVersion, routineId: routine.id, sessionId: run.sessionId }); });
                return null;
              }
              const renderHook = async (enabled, callbackVersion = 1) => { flushSync(() => root.render(<Notifications enabled={enabled} callbackVersion={callbackVersion} />)); await settle(); };
              try {
                await renderHook(true);
                assert(getCalls === 0, "notification hook does not fetch or notify historical runs at mount");
                let releaseFirst;
                getHandler = () => getCalls === 1 ? new Promise(resolve => { releaseFirst = resolve; }) : Promise.resolve(sample("race-run", "completed"));
                emit(); await until(() => !!releaseFirst, "first notification read");
                emit(); releaseFirst(sample("race-run", "starting"));
                await until(() => notices.length === 1, "coalesced terminal notification");
                assert(getCalls === 2, "terminal invalidation during a pending starting read is fetched again");
                assert(notices[0].title === "AgenC · Routines" && notices[0].options.body === "Review project: finished.", "completion notification uses concise routine status");
                emit(); await settle(); assert(notices.length === 1, "duplicate terminal event is deduplicated");
                await renderHook(true, 2); notices[0].onclick(); await settle();
                assert(clicks[0]?.callbackVersion === 2 && clicks[0]?.sessionId === "notification-session" && focusCalls === 1 && notices[0].closed, "notification click focuses and opens session through latest callback");
                await renderHook(false);
                getHandler = () => Promise.resolve(sample("global-off", "completed")); emit(); await settle();
                assert(notices.length === 1, "global notification setting suppresses alerts");
                await renderHook(true); emit(); await settle();
                assert(notices.length === 1, "enabling notifications does not replay a suppressed completion");
                getHandler = () => Promise.resolve(sample("routine-off", "completed", false)); emit(); await settle();
                assert(notices.length === 1, "per-routine setting suppresses alerts");
                focused = true; getHandler = () => Promise.resolve(sample("focused-run", "completed")); emit(); await settle();
                assert(notices.length === 1, "focused application suppresses desktop alerts");
                focused = false; emit(); await settle();
                assert(notices.length === 1, "losing focus does not replay suppressed completion");
                getHandler = () => Promise.resolve(sample("cancelled-run", "cancelled")); emit(); await settle();
                assert(notices.length === 1, "user cancellation is not announced as completion");
                getHandler = () => Promise.resolve(sample("failed-run", "failed")); emit(); await settle();
                assert(notices.length === 2 && notices[1].options.body.includes("failed"), "failed run produces one alert");
                getHandler = () => Promise.resolve(sample("interrupted-run", "interrupted")); emit(); await settle();
                assert(notices.length === 3 && notices[2].options.body.includes("interrupted"), "interrupted run produces one alert");
                const beforeIgnored = getCalls; emit("updated"); await settle();
                assert(getCalls === beforeIgnored, "configuration invalidations do not query notification state");
                getHandler = () => Promise.reject(Error("Core disconnected")); emit(); await settle();
                assert(notices.length === 3, "Core disconnection cannot fabricate completion");
                let releaseUnmount;
                getHandler = () => new Promise(resolve => { releaseUnmount = resolve; }); emit();
                await until(() => !!releaseUnmount, "pending unmount read");
                flushSync(() => root.render(<div />)); releaseUnmount(sample("after-unmount", "completed")); await settle();
                assert(notices.length === 3 && listeners.size === 0, "unmount unsubscribes and suppresses pending notification read");
              } finally {
                document.hasFocus = actualFocus; window.focus = actualWindowFocus; window.Notification = actualNotification;
              }
              return assertions;
            },
            async exercise() {
              await render();
              check(all(".routine-template").length === ROUTINE_TEMPLATES.length, "every offered template renders");
              check(all(".routine-template-title > svg.routine-template-icon").length === ROUTINE_TEMPLATES.length, "all template titles use SVG icons");
              check(!document.querySelector(".routine-template-symbol"), "template titles contain no legacy font glyphs");
              for (const [index, icon] of all(".routine-template-title > svg").entries()) {
                check(icon.dataset.routineIcon === ROUTINE_TEMPLATES[index].icon, "template SVG matches " + ROUTINE_TEMPLATES[index].name);
                check(icon.getAttribute("width") === "18" && icon.getAttribute("height") === "18" && icon.getAttribute("viewBox") === "0 0 24 24", "template SVG dimensions are explicit: " + icon.dataset.routineIcon);
                check(icon.getAttribute("aria-hidden") === "true" && icon.getAttribute("focusable") === "false" && !icon.hasAttribute("tabindex") && !icon.textContent, "template SVG is decorative: " + icon.dataset.routineIcon);
                check(icon.parentElement.textContent.trim() === ROUTINE_TEMPLATES[index].name, "template title keeps its readable name: " + icon.dataset.routineIcon);
                const scheduleIcon = icon.closest(".routine-template").querySelector("small svg");
                check(scheduleIcon?.dataset.routineSchedule === (ROUTINE_TEMPLATES[index].preset === "manual" ? "manual" : "scheduled") && scheduleIcon.getAttribute("aria-hidden") === "true", "schedule hint matches template timing: " + icon.dataset.routineIcon);
              }
              // Every routine.updated starts a new list read. A read slower than
              // the gap between updates used to be replaced before it answered,
              // so "Loading routines…" stayed up for as long as updates kept
              // coming. The first answer now ends it.
              const promptList = window.agenc.routineList;
              window.agenc.routineList = async () => { await wait(400); return promptList(); };
              let storming = true;
              const storm = (async () => {
                while (storming) {
                  listeners.forEach(listener => listener({ kind: "routine-updated", id: "storm-routine", reason: "run" }));
                  await wait(150);
                }
              })();
              try {
                await render();
                check(!document.body.textContent.includes("Loading routines…"), "routine updates during a slow read do not keep the list loading");
              } finally {
                storming = false;
                await storm;
                window.agenc.routineList = promptList;
              }
              await newEditor();
              check(button("Create").disabled, "empty create form is disabled");
              await input(editorInput, "Daily review");
              await input("#routine-instructions", "Inspect changes without editing files.");
              await click(document.querySelector(".routine-folder"));
              check(document.querySelector(".routine-folder").title === "/workspace/selected", "folder picker updates draft");
              await clickText("hourly"); await input('[aria-label="Minute of the hour"]', "61"); await clickText("Create");
              check(document.querySelector('[role="alert"]').textContent.includes("minute"), "invalid hourly minute stays in editor");
              check(callCount("create") === 0, "invalid schedule does not call Core");
              await clickText("custom"); await input('[aria-label="Cron expression"]', "* * * * * *"); await clickText("Create");
              check(document.querySelector('[role="alert"]').textContent.includes("five-field"), "invalid custom cron shows validation");
              await clickText("weekdays"); await input('[aria-label="Run time"]', "16:45");
              // A new routine starts read-only; the picker offers what a session
              // could use and says what a scheduled run in that mode may do.
              check(document.querySelector('button[aria-label="Routine permissions"]')?.textContent.includes("Read-only"), "a new routine starts read-only");
              check(/Anything that would change it/.test(document.body.textContent), "the editor states what a read-only run may do");
              check(document.querySelector('button[aria-label="Routine model"]')?.textContent.includes("Test model · OpenAI"), "new routines start with the app model");
              const tabKey = async key => { document.querySelector('[role="tab"][aria-selected="true"]').dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); await settle(); };
              await tabKey("Home");
              check(document.querySelector('[role="tab"][aria-selected="true"]').id === "routine-tab-behavior", "Home keeps the first options tab selected");
              await tabKey("End"); await tabKey("End");
              check(document.querySelector('[role="tab"][aria-selected="true"]').id === "routine-tab-notifications", "End keeps the last options tab selected");
              await tabKey("ArrowLeft");
              check(document.activeElement.id === "routine-tab-behavior", "arrow key moves tab focus and selection together");
              await clickText("notifications");
              check(document.querySelector('[role="tabpanel"]').textContent.includes("notifications are off"), "global notification preference is explained");
              await click(document.querySelector('[role="tabpanel"] [role="switch"]'));
              failure = "create"; await clickText("Create");
              check(document.querySelector("#routine-instructions").value === "Inspect changes without editing files.", "failed save preserves instructions");
              check(document.querySelector(editorInput).value === "Daily review", "failed save preserves name");
              check(document.querySelector('[role="alert"]').textContent.includes("Core rejected create"), "Core save failure is visible");
              await clickText("Create");
              await until(() => all(".routine-card").length === 1, "created routine");
              check(lastCall("create").params.schedule.expression === "45 16 * * 1-5", "weekday UI sends correct cron");
              // Plan mode cannot finish unattended, so it is not offered.
              check(lastCall("create").params.permissionMode === "default", "routines are created read-only unless a mode is chosen");
              check(all(".routine-card")[0].querySelector(".routine-mode")?.textContent === "read-only", "the list shows each routine's mode");
              check(callCount("trust") === 0, "a read-only routine trusts no folder");
              check(lastCall("create").params.model === "test-model" && lastCall("create").params.provider === "openai", "chosen model provider reach Core");
              check(lastCall("create").params.notifyOnCompletion === false, "notification toggle is saved");
              const originalRevision = records[0].updatedAt;
              await rowAction("Edit");
              check(document.querySelector('[aria-label="Run time"]').value === "16:45", "edit restores weekday run time");
              check(button("weekdays").getAttribute("aria-pressed") === "true", "edit restores weekday preset");
              await input(editorInput, "Renamed review"); await clickText("manual"); await choose("Routine model", "Local model · Ollama");
              await choose("Routine permissions", "Bypass permissions");
              { const said = document.querySelector('[role="tabpanel"]').textContent;
                check(/write only inside this project/.test(said), "the editor states where a Bypass run's commands may write");
                check(/MCP tools you have set up can still act outside the project and use the network without approval/.test(said), "the editor says plainly what configured MCP tools may do in a Bypass run"); }
              await clickText("Save changes");
              check(lastCall("update").params.expectedUpdatedAt === originalRevision, "edit carries optimistic concurrency revision");
              check(lastCall("update").params.patch.model === "local-model" && lastCall("update").params.patch.provider === "ollama", "an explicit model updates both fields");
              check(lastCall("update").params.patch.permissionMode === "bypassPermissions", "the chosen mode reaches Core");
              check(lastCall("trust")?.params.cwd === records[0].cwd, "choosing Bypass trusts the routine's folder, as it does for a session");
              check(all(".routine-card")[0].querySelector(".routine-mode")?.textContent === "bypass", "the list shows the new mode");
              await rowAction("Edit");
              check(document.querySelector('button[aria-label="Routine permissions"]')?.textContent.includes("Bypass permissions"), "the editor opens a routine in its own mode");
              await leaveEditor();
              await rowAction("Pause");
              check(records[0].enabled === false && await rowMenuHas("Resume"), "pause is persisted and offered as resume");
              await rowAction("Resume");
              check(records[0].enabled === true && await rowMenuHas("Pause"), "resume is persisted and offered as pause");
              await rowAction("Run now");
              check(await rowMenuDisabled("Run now"), "active routine cannot run twice");
              check(await rowMenuDisabled("Delete"), "active routine cannot be deleted");
              await rowAction("History");
              check(document.querySelector(".routine-history").textContent.includes("Needs permission"), "history exposes Core permission wait");
              await clickText("Review request");
              check(opened.length === 1 && opened[0].sessionId === "session-one", "review opens owning session");
              await clickText("Cancel run");
              check(lastCall("cancel").params.runId === runRecords[0].id && document.querySelector(".routine-run").textContent.includes("cancelled"), "cancel targets exact Core run and refreshes history");
              const oldHistoryCount = callCount("history");
              runRecords[0] = { ...runRecords[0], status: "completed" };
              records[0] = { ...records[0], lastRun: runRecords[0] };
              listeners.forEach(listener => listener({ kind: "routine-updated", id: records[0].id, reason: "run" }));
              await until(() => document.querySelector(".routine-run").textContent.includes("completed"), "event-driven history refresh");
              check(callCount("history") > oldHistoryCount, "Core invalidation refreshes open history");
              await clickText("Open session"); check(opened.length === 2, "completed run session can open");
              await pressSidebarRoutines();
              check(!document.querySelector(".routine-history") && all(".routine-card").length === 1, "the sidebar's Routines leaves run history for the list");
              await rowAction("Delete");
              check(document.querySelector("dialog").open, "delete requires confirmation");
              await clickText("Keep routine"); check(callCount("delete") === 0, "keep routine sends no delete");
              await rowAction("Delete");
              failure = "delete"; await clickText("Delete", document.querySelector("dialog"));
              check(document.querySelector("dialog").open && records.length === 1, "delete failure preserves confirmation and routine");
              await clickText("Delete", document.querySelector("dialog"));
              check(records.length === 0 && !document.querySelector("dialog").open, "confirmed delete removes routine");
              await newEditor(); await input(editorInput, "Unsaved review");
              flushSync(() => root.render(<div>Another workspace pane</div>));
              await render(true);
              check(document.querySelector(editorInput).value === "Unsaved review", "returning to routines restores unsaved editor state");
              await pressSidebarRoutines();
              check(document.querySelector("dialog").open, "the sidebar's Routines asks before dropping an unsaved form");
              await clickText("Keep editing"); check(document.querySelector(editorInput).value === "Unsaved review", "keep editing after the sidebar press keeps the draft");
              await leaveEditor();
              check(document.querySelector("dialog").open, "dirty editor asks before discarding");
              await clickText("Keep editing"); check(document.querySelector(editorInput).value === "Unsaved review", "keep editing preserves draft");
              await leaveEditor(); await clickText("Discard"); check(!document.querySelector(".routine-editor"), "discard closes draft");
              const beforeTemplate = callCount("create");
              const beforeTemplateRuns = callCount("run");
              for (const template of ROUTINE_TEMPLATES) {
                const icon = document.querySelector('svg[data-routine-icon="' + template.icon + '"]');
                icon.dispatchEvent(new MouseEvent("click", { bubbles: true })); await settle();
                check(document.querySelector(editorInput).value === template.name && button(template.preset).getAttribute("aria-pressed") === "true", "template icon opens the correct scheduled draft: " + template.name);
                check(document.querySelector("#routine-instructions").value === template.instructions, "template keeps its instructions: " + template.name);
                check(callCount("create") === beforeTemplate && callCount("run") === beforeTemplateRuns, "opening a template does not create or run it: " + template.name);
                await leaveEditor();
                check(!document.querySelector(".routine-editor") && !document.querySelector("dialog").open, "unchanged template draft can be cancelled: " + template.name);
              }
              await input("#routine-request", "Review my local project"); await clickText("Draft routine");
              check(document.querySelector("#routine-instructions").value === "Review my local project", "draft request preserves user instructions");
              await leaveEditor();
              unavailable = true; await render();
              check(all(".routines-header button").find(node => node.textContent.includes("New routine")).disabled, "offline Core disables create");
              check(document.querySelector('[role="alert"]').textContent.includes("Core is offline"), "offline failure is visible");
              unavailable = false; await clickText("Retry"); await settle();
              check(!all(".routines-header button").find(node => node.textContent.includes("New routine")).disabled, "retry recovers Core controls");
              const cardsBefore = all(".routine-card").length;
              await newEditor();
              await input(editorInput, "Default model routine");
              await input("#routine-instructions", "Report without changing files.");
              await clickText("Create");
              await until(() => all(".routine-card").length === cardsBefore + 1, "created a routine with the app model");
              check(lastCall("create").params.provider === appModel.provider, "create sends the app provider");
              check(lastCall("create").params.model === appModel.model, "create sends the app model");
              const legacy = records.at(-1);
              delete legacy.provider;
              delete legacy.model;
              await render();
              await rowAction("Run now", records.length - 1);
              check(lastCall("update").params.patch.model === appModel.model, "an old routine uses the app model");
              check(lastCall("run").params.expectedUpdatedAt === records.at(-1).updatedAt, "run carries the model update revision");
              hasModels = false;
              await render();
              await newEditor();
              await input(editorInput, "No model yet");
              await input("#routine-instructions", "Report without changing files.");
              check(button("Create").disabled, "a routine requires a model");
              check(document.querySelector(".routine-model-note").textContent.includes("No models are available for routines."), "the form explains missing models");
              await clickText("Choose a model");
              check(modelChoiceRequests === 1, "the form opens the app model choice");
              hasModels = true;
              window.__ROUTINE_IPC_CALLS = calls;
              return checks;
            },
            async theme(theme, width) {
              await render(); document.documentElement.className = theme;
              document.getElementById("shell").style.width = width + "px"; await settle();
              const pane = document.querySelector(".routines-workspace");
              const templateIcons = all(".routine-template-title > svg").map(icon => {
                const rect = icon.getBoundingClientRect(), title = icon.parentElement, titleRect = title.getBoundingClientRect();
                return { name: icon.dataset.routineIcon, width: rect.width, height: rect.height, color: getComputedStyle(icon).color, titleColor: getComputedStyle(title).color,
                  contained: rect.left >= titleRect.left && rect.right <= titleRect.right && rect.top >= titleRect.top && rect.bottom <= titleRect.bottom };
              });
              const result = { theme, width: pane.clientWidth, scrollWidth: pane.scrollWidth, color: getComputedStyle(pane).color, templateIcons };
              await newEditor(); await input(editorInput, "A reviewable routine");
              await input("#routine-instructions", "Inspect this project and report what changed.");
              await settle();
              result.editorWidth = pane.clientWidth; result.editorScrollWidth = pane.scrollWidth;
              result.descriptionWidth = document.querySelector(".routine-setting small").getBoundingClientRect().width;
              return result;
            },
            async screenshotPage(theme, page) {
              records = []; runRecords = []; await render(); document.documentElement.className = theme;
              document.getElementById("shell").style.width = "1200px";
              if (page !== "overview") {
                await click(document.querySelector(".routine-template"));
                if (page === "notifications") await clickText("notifications");
              }
              window.scrollTo(0, 0); document.querySelector(".routine-editor input")?.blur(); await settle();
            },
            reducedMotion() {
              return {
                matches: matchMedia("(prefers-reduced-motion: reduce)").matches,
                buttonTransition: getComputedStyle(document.querySelector(".routine-button")).transitionDuration,
                toggleTransition: getComputedStyle(document.querySelector(".routine-toggle"), "::after").transitionDuration,
              };
            },
          };
        `,
      },
      bundle: true, format: "iife", platform: "browser", loader: { ".svg": "dataurl", ".png": "dataurl" }, outfile: join(dir, "renderer.js"), logLevel: "silent",
    });
    await copyFile(join(repoRoot, "src/renderer/styles.css"), join(dir, "styles.css"));
    await writeFile(join(dir, "index.html"), '<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="renderer.css"><style>html,body,#root{height:100%;margin:0;overflow:auto}#shell{width:1100px;min-height:760px;margin:0;background:var(--bg)}</style></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(dir, "main.cjs"), String.raw`
      const { app, BrowserWindow } = require("electron");
      app.setPath("userData", process.env.ROUTINES_HARNESS_PROFILE);
      const { mkdir, writeFile } = require("node:fs/promises");
      const { join } = require("node:path");
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true } });
        try {
          await window.loadURL("about:blank");
          window.webContents.debugger.attach("1.3");
          await window.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
          await window.loadFile(process.env.ROUTINES_HARNESS_HTML);
          const evaluate = code => window.webContents.executeJavaScript("(async () => { " + code + " })()", true);
          const checks = await evaluate("return await window.__ROUTINES.exercise()");
          const ipcCalls = await evaluate("return window.__ROUTINE_IPC_CALLS ?? []");
          const notificationChecks = await evaluate("return await window.__ROUTINES.notifications()");
          const inspectionChecks = await evaluate("return await window.__ROUTINES.readOnlySession()");
          const themes = [];
          for (const theme of ["", "theme-dark", "theme-glass", "theme-dark theme-glass"]) {
            for (const width of [1100, 360]) {
              await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
              themes.push(await evaluate("return await window.__ROUTINES.theme(" + JSON.stringify(theme) + ", " + width + ")"));
              const output = process.env.ROUTINES_SCREENSHOT_DIR;
              if (output) {
                await mkdir(output, { recursive: true });
                const image = await window.webContents.capturePage();
                if (image.isEmpty()) throw Error("Empty routine screenshot");
                await writeFile(join(output, (theme.replaceAll(" ", "-") || "theme-light") + "-" + width + ".png"), image.toPNG());
              }
            }
          }
          await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
          const reducedMotion = await evaluate("await new Promise(resolve => requestAnimationFrame(resolve)); return window.__ROUTINES.reducedMotion()");
          if (process.env.ROUTINES_SCREENSHOT_DIR) {
            await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
            for (const [theme, page] of [["theme-dark", "overview"], ["", "overview"], ["theme-glass", "overview"], ["theme-dark theme-glass", "overview"], ["theme-dark", "editor"], ["theme-dark", "notifications"], ["", "editor"]]) {
              await evaluate("await window.__ROUTINES.screenshotPage(" + JSON.stringify(theme) + ", " + JSON.stringify(page) + ")");
              const image = await window.webContents.capturePage();
              if (image.isEmpty()) throw Error("Empty overview/editor screenshot");
              await writeFile(join(process.env.ROUTINES_SCREENSHOT_DIR, (theme.replaceAll(" ", "-") || "theme-light") + "-" + page + "-1200.png"), image.toPNG());
              const contentHeight = await evaluate("return Math.max(900, Math.ceil(document.querySelector('.routines-workspace').getBoundingClientRect().height))");
              await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1200, height: contentHeight, deviceScaleFactor: 1, mobile: false });
              await evaluate("await new Promise(resolve => requestAnimationFrame(resolve))");
              const fullPage = await window.webContents.debugger.sendCommand("Page.captureScreenshot", {
                format: "png", captureBeyondViewport: true,
                clip: { x: 0, y: 0, width: 1200, height: contentHeight, scale: 1 },
              });
              await writeFile(join(process.env.ROUTINES_SCREENSHOT_DIR, (theme.replaceAll(" ", "-") || "theme-light") + "-" + page + "-full.png"), Buffer.from(fullPage.data, "base64"));
              await window.webContents.debugger.sendCommand("Emulation.setDeviceMetricsOverride", { width: 1200, height: 900, deviceScaleFactor: 1, mobile: false });
            }
          }
          process.stdout.write("ROUTINES_RESULT:" + JSON.stringify({ checks, notificationChecks, inspectionChecks, themes, reducedMotion, ipcCalls }) + "\n");
          app.exit(0);
        } catch (error) { process.stderr.write(String(error.stack || error) + "\n"); app.exit(1); }
      });
    `);
    const output = await new Promise<{ stdout: string; stderr: string }>((done, reject) => {
      const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", ROUTINES_HARNESS_PROFILE: profile, ROUTINES_HARNESS_HTML: join(dir, "index.html") };
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(dir, "main.cjs")], { cwd: repoRoot, env, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Routine Electron harness timed out.\n" + stderr)); }, 30_000);
      child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
      child.on("error", error => { clearTimeout(timeout); reject(error); });
      child.on("close", code => { clearTimeout(timeout); if (code !== 0) reject(Error(`Routine Electron harness exited ${code}.\n${stderr}`)); else done({ stdout, stderr }); });
    });
    const line = output.stdout.split("\n").find(value => value.startsWith("ROUTINES_RESULT:"));
    if (!line) throw Error("Routine harness returned no result.\n" + output.stdout + output.stderr);
    return JSON.parse(line.slice("ROUTINES_RESULT:".length)) as HarnessResult;
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("Routines pane rendered behavior", () => {
  it("runs the CRUD, permission/history, error recovery and theme flows in isolated Electron", async () => {
    const result = await runHarness();
    expect(result.checks.length).toBeGreaterThanOrEqual(35);
    expect(result.notificationChecks.length).toBeGreaterThanOrEqual(15);
    expect(result.inspectionChecks).toHaveLength(6);
    expect(result.themes).toHaveLength(8);
    for (const theme of result.themes) {
      expect(theme.scrollWidth, `list overflow: ${theme.theme} at ${theme.width}`).toBeLessThanOrEqual(theme.width + 1);
      expect(theme.editorScrollWidth, `editor overflow: ${theme.theme} at ${theme.width}`).toBeLessThanOrEqual(theme.editorWidth + 1);
      expect(theme.descriptionWidth, `permission explanation width: ${theme.theme} at ${theme.width}`).toBeGreaterThanOrEqual(140);
      expect(theme.color).not.toBe("rgba(0, 0, 0, 0)");
      expect(theme.templateIcons).toHaveLength(ROUTINE_TEMPLATE_COUNT);
      for (const icon of theme.templateIcons) {
        expect(icon.width, `${icon.name} width in ${theme.theme} at ${theme.width}`).toBe(18);
        expect(icon.height, `${icon.name} height in ${theme.theme} at ${theme.width}`).toBe(18);
        expect(icon.contained, `${icon.name} stays in its title in ${theme.theme} at ${theme.width}`).toBe(true);
        expect(icon.color).toBe(icon.titleColor);
        expect(icon.color).not.toBe("rgba(0, 0, 0, 0)");
      }
    }
    // The fixture accepts any payload, so the pane could send one Core's
    // ingress refuses and this suite would still pass. It did: every create
    // carried provider "" and model "", which ingress reads as malformed, so
    // no routine could be created without an explicit model. Validate the
    // payloads the pane actually sent with the real parsers.
    const creates = result.ipcCalls.filter(call => call.method === "create");
    const updates = result.ipcCalls.filter(call => call.method === "update");
    expect(creates.length).toBeGreaterThan(0);
    expect(updates.length).toBeGreaterThan(0);
    for (const call of creates) expect(() => parseRoutineCreate(call.params)).not.toThrow();
    for (const call of updates) expect(() => parseRoutineUpdate(call.params)).not.toThrow();

    expect(result.reducedMotion).toEqual({ matches: true, buttonTransition: "0s", toggleTransition: "0s" });
  }, 40_000);
});
