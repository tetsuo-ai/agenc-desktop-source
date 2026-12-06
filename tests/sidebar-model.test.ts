import { describe, expect, it } from "vitest";

import type { SessionInfo } from "../src/shared/types.js";
import {
  buildSidebarModel,
  PRIVATE_FOLDER_NAME,
  sidebarSessionProject,
  sidebarSessionProjectCwd,
  sidebarWorkspaceLabel,
  stableSidebarWorkspaceOrder,
} from "../src/renderer/src/sidebarModel.js";

function session(
  sessionId: string,
  options: { readonly cwd?: string; readonly createdAt?: string } = {},
): SessionInfo {
  return { sessionId, ...options };
}

function ids(sessions: readonly SessionInfo[]): readonly string[] {
  return sessions.map(({ sessionId }) => sessionId);
}

describe("buildSidebarModel", () => {
  it("keeps header identity in sync with moved groups without conflating same-named folders", () => {
    const task = session("task", { cwd: "/worktrees/task" });
    const sourceProjectCwd = "/projects/original";
    for (const group of ["original", " Release planning ", "", undefined]) {
      const meta = { sourceProjectCwd, group };
      const model = buildSidebarModel({ sessions: [task], sessionMeta: { task: meta }, knownWorkspaces: [sourceProjectCwd] });
      const bucket = model.projects.find(project => project.sessions.includes(task))!;
      expect(sidebarSessionProject(task, meta)).toEqual({ id: bucket.id, name: bucket.name, cwd: bucket.cwd });
    }
    const pinnedMeta = { sourceProjectCwd, group: "Release planning", pinned: true };
    expect(sidebarSessionProject(task, pinnedMeta)?.name).toBe("Release planning");
    expect(sidebarSessionProject(task, { sourceProjectCwd: "/one/original", group: "original" })?.id)
      .not.toBe(sidebarSessionProject(task, { sourceProjectCwd: "/two/original", group: "original" })?.id);
    expect(sidebarSessionProject({}, { group: "Planning" })).toEqual({ id: "group:Planning", name: "Planning", cwd: null });
    expect(sidebarSessionProject(task, { sourceProjectCwd, group: "Planning" })).toEqual(
      sidebarSessionProject({ cwd: "/another/task" }, { group: "Planning" }));
    expect(sidebarSessionProject({}, undefined)).toBeNull();
    expect(task.cwd).toBe("/worktrees/task");
  });

  it("groups isolated worktrees under their exact source project without changing execution directories", () => {
    const source = "/work/project";
    const first = session("first", { cwd: "/storage/worktrees/uuid-one" });
    const second = session("second", { cwd: "/storage/worktrees/uuid-two" });
    const sessionMeta = {
      first: { group: "project", sourceProjectCwd: source },
      second: { group: "project", sourceProjectCwd: source },
    };
    const knownWorkspaces = [...new Set([first, second].map(value => sidebarSessionProjectCwd(value, sessionMeta[value.sessionId as keyof typeof sessionMeta])!))];
    const model = buildSidebarModel({ sessions: [first, second], sessionMeta, knownWorkspaces });
    expect(model.projects).toHaveLength(1);
    expect(model.projects[0]).toMatchObject({ id: source, name: "project", cwd: source });
    // Sidebar's existing plus action uses this non-null project cwd.
    expect(model.projects[0]!.sessions).toEqual([first, second]);
    expect(first.cwd).toBe("/storage/worktrees/uuid-one");
    expect(second.cwd).toBe("/storage/worktrees/uuid-two");
  });

  it("keeps same-named source projects separate for isolated sessions", () => {
    const first = "/work/one/project", second = "/work/two/project";
    const model = buildSidebarModel({
      sessions: [session("first", { cwd: "/storage/uuid-one" }), session("second", { cwd: "/storage/uuid-two" })],
      sessionMeta: { first: { group: "project", sourceProjectCwd: first }, second: { group: "project", sourceProjectCwd: second } },
      knownWorkspaces: [first, second],
    });
    expect(model.projects.map(project => ({ cwd: project.cwd, ids: ids(project.sessions) }))).toEqual([
      { cwd: first, ids: ["first"] }, { cwd: second, ids: ["second"] },
    ]);
  });

  it("preserves explicitly named virtual groups on sessions with a source association", () => {
    const model = buildSidebarModel({
      sessions: [session("task", { cwd: "/storage/uuid-one" })],
      sessionMeta: { task: { group: "Release planning", sourceProjectCwd: "/work/project" } },
      knownWorkspaces: ["/work/project"],
    });
    expect(model.projects).toMatchObject([
      { id: "/work/project", cwd: "/work/project", sessions: [] },
      { id: "group:Release planning", cwd: null, sessions: [{ sessionId: "task" }] },
    ]);
  });

  it("uses a known source project when an isolated session has no manual group", () => {
    const model = buildSidebarModel({
      sessions: [session("task", { cwd: "/storage/uuid-one" }), session("scratch", { cwd: "/storage/uuid-two" })],
      sessionMeta: { task: { sourceProjectCwd: "/work/project" }, scratch: { sourceProjectCwd: "/work/project", projectless: true } },
      knownWorkspaces: ["/work/project"],
    });
    expect(ids(model.projects[0]!.sessions)).toEqual(["task"]);
    expect(ids(model.recents)).toEqual(["scratch"]);
  });

  it("keeps legacy cwd behavior and ignores empty or malformed source metadata", () => {
    const value = session("legacy", { cwd: "/work/legacy" });
    for (const sourceProjectCwd of [undefined, "", "  ", 42, null]) {
      expect(sidebarSessionProjectCwd(value, { sourceProjectCwd: sourceProjectCwd as string | undefined })).toBe("/work/legacy");
    }
    expect(sidebarSessionProjectCwd(value, undefined)).toBe("/work/legacy");
    expect(sidebarSessionProjectCwd(session("unknown"), undefined)).toBeNull();
    expect(sidebarSessionProjectCwd(value, { sourceProjectCwd: "  /work/source  " })).toBe("/work/source");
  });

  it("keeps existing project positions when the selected workspace changes", () => {
    const stored = ["/work/alpha", "/work/beta", "/work/gamma"];
    const sessions = ["/work/beta", "/work/alpha"];

    expect(stableSidebarWorkspaceOrder(stored, sessions, "/work/beta")).toEqual(
      stored,
    );
    expect(stableSidebarWorkspaceOrder(stored, sessions, "/work/gamma")).toEqual(
      stored,
    );
    expect(stableSidebarWorkspaceOrder(stored, sessions, "/work/delta")).toEqual([
      ...stored,
      "/work/delta",
    ]);
  });

  it("uses the same project label for Windows and POSIX workspace paths", () => {
    expect(sidebarWorkspaceLabel("C:\\work\\repo")).toEqual({
      name: "repo",
      hint: "C:\\work",
    });
    expect(sidebarWorkspaceLabel("/work/repo")).toEqual({
      name: "repo",
      hint: "/work",
    });
  });

  it("shows pinned sessions once and excludes them from projects and recents", () => {
    const model = buildSidebarModel({
      sessions: [
        session("pinned", { cwd: "/work/alpha", createdAt: "2026-01-03" }),
        session("project", { cwd: "/work/alpha", createdAt: "2026-01-02" }),
        session("recent", { cwd: "/work/alpha", createdAt: "2026-01-01" }),
      ],
      sessionMeta: {
        pinned: { pinned: true, group: "alpha" },
        project: { group: "alpha" },
      },
      knownWorkspaces: ["/work/alpha"],
    });

    expect(ids(model.pinned)).toEqual(["pinned"]);
    // "recent" has no stored group, but its cwd matches a known workspace,
    // so it files under that project instead of Recents.
    expect(ids(model.projects[0]?.sessions ?? [])).toEqual([
      "project",
      "recent",
    ]);
    expect(ids(model.recents)).toEqual([]);
    expect(
      [
        ...model.pinned,
        ...model.projects.flatMap(({ sessions }) => sessions),
        ...model.recents,
      ].map(({ sessionId }) => sessionId),
    ).toEqual(["pinned", "project", "recent"]);
  });

  it("keeps workspaces with the same basename distinct by their full cwd", () => {
    const first = "/Users/alice/apps/core";
    const second = "/Users/bob/libs/core";
    const model = buildSidebarModel({
      sessions: [
        session("alice-core", { cwd: first }),
        session("bob-core", { cwd: second }),
      ],
      sessionMeta: {
        "alice-core": { group: "core" },
        "bob-core": { group: "core" },
      },
      knownWorkspaces: [first, second],
    });

    expect(model.projects).toMatchObject([
      {
        id: first,
        name: "core",
        hint: "/Users/alice/apps",
        cwd: first,
        sessions: [{ sessionId: "alice-core" }],
      },
      {
        id: second,
        name: "core",
        hint: "/Users/bob/libs",
        cwd: second,
        sessions: [{ sessionId: "bob-core" }],
      },
    ]);
  });

  it("keeps a workspace distinct from a same-named group with no path", () => {
    // A session tagged "work" whose own folder is gone becomes a virtual group
    // beside the real workspace. Both rows read "work" but keep separate IDs.
    const workspace = "/Users/user/claude-agenc/work";
    const model = buildSidebarModel({
      sessions: [session("in-folder", { cwd: workspace }), session("folder-gone")],
      sessionMeta: {
        "in-folder": { group: "work" },
        "folder-gone": { group: "work" },
      },
      knownWorkspaces: [workspace],
    });

    expect(model.projects).toMatchObject([
      {
        id: workspace,
        name: "work",
        hint: "/Users/user/claude-agenc",
        cwd: workspace,
      },
      { id: "group:work", name: "work", hint: "", cwd: null },
    ]);
  });

  it("preserves exact paths internally for duplicate names beside a pathless group", () => {
    const alice = "/Users/alice/apps/core";
    const bob = "/Users/bob/libs/core";
    const model = buildSidebarModel({
      sessions: [
        session("alice-core", { cwd: alice }),
        session("bob-core", { cwd: bob }),
        session("core-gone"),
      ],
      sessionMeta: {
        "alice-core": { group: "core" },
        "bob-core": { group: "core" },
        "core-gone": { group: "core" },
      },
      knownWorkspaces: [alice, bob],
    });

    expect(
      model.projects.map(({ id, name, cwd }) => ({ id, name, cwd })),
    ).toEqual([
      { id: alice, name: "core", cwd: alice },
      { id: bob, name: "core", cwd: bob },
      { id: "group:core", name: "core", cwd: null },
    ]);
  });

  it("includes known workspaces even when they have no sessions", () => {
    const model = buildSidebarModel({
      sessions: [],
      sessionMeta: {},
      knownWorkspaces: [
        "/work/empty-one",
        "/work/empty-two",
        "/work/empty-one",
        "   ",
      ],
    });

    expect(model.projects).toEqual([
      {
        id: "/work/empty-one",
        name: "empty-one",
        hint: "/work",
        cwd: "/work/empty-one",
        sessions: [],
      },
      {
        id: "/work/empty-two",
        name: "empty-two",
        hint: "/work",
        cwd: "/work/empty-two",
        sessions: [],
      },
    ]);
  });

  it("uses virtual projects for custom groups and keeps exact workspaces separate", () => {
    const model = buildSidebarModel({
      sessions: [
        session("research", { cwd: "/work/alpha" }),
        session("ops-without-cwd"),
        session("blank-group", { cwd: "/work/alpha" }),
      ],
      sessionMeta: {
        research: { group: "Research" },
        "ops-without-cwd": { group: "Ops" },
        "blank-group": { group: "   " },
      },
      knownWorkspaces: ["/work/alpha"],
    });

    expect(model.projects).toMatchObject([
      // "blank-group" carries no usable group but sits in a known
      // workspace, so it files under the exact project by cwd.
      {
        id: "/work/alpha",
        cwd: "/work/alpha",
        sessions: [{ sessionId: "blank-group" }],
      },
      {
        id: "group:Ops",
        name: "Ops",
        hint: "",
        cwd: null,
        sessions: [{ sessionId: "ops-without-cwd" }],
      },
      {
        id: "group:Research",
        name: "Research",
        hint: "",
        cwd: null,
        sessions: [{ sessionId: "research" }],
      },
    ]);
    expect(ids(model.recents)).toEqual([]);
  });

  it("keeps pinned and project sessions stable when last-opened changes", () => {
    const model = buildSidebarModel({
      sessions: [
        session("pin-unordered-old", { createdAt: "2026-01-01T00:00:00Z" }),
        session("pin-twenty", { createdAt: "2026-01-04T00:00:00Z" }),
        session("pin-ten", { createdAt: "2026-01-02T00:00:00Z" }),
        session("pin-unordered-new", { createdAt: "2026-01-03T00:00:00Z" }),
        session("project-new", {
          cwd: "/work/app",
          createdAt: "2026-01-02T00:00:00Z",
        }),
        session("project-opened-old", {
          cwd: "/work/app",
          createdAt: "2026-01-01T00:00:00Z",
        }),
      ],
      sessionMeta: {
        "pin-unordered-old": {
          pinned: true,
          lastOpenedAt: "2026-03-01T00:00:00Z",
        },
        "pin-twenty": { pinned: true, order: 20 },
        "pin-ten": { pinned: true, order: 10 },
        "pin-unordered-new": { pinned: true },
        "project-new": { group: "app" },
        "project-opened-old": {
          group: "app",
          lastOpenedAt: "2026-02-01T00:00:00Z",
        },
      },
      knownWorkspaces: ["/work/app"],
    });

    expect(ids(model.pinned)).toEqual([
      "pin-ten",
      "pin-twenty",
      "pin-unordered-new",
      "pin-unordered-old",
    ]);
    expect(ids(model.projects[0]?.sessions ?? [])).toEqual([
      "project-new",
      "project-opened-old",
    ]);
  });

  it("sorts recents by last-opened activity with created time as fallback", () => {
    const model = buildSidebarModel({
      sessions: [
        session("created-latest", { createdAt: "2026-03-01T00:00:00Z" }),
        session("opened-latest", { createdAt: "2026-01-01T00:00:00Z" }),
        session("tie-b", { createdAt: "2026-02-01T00:00:00Z" }),
        session("tie-a", { createdAt: "2026-02-01T00:00:00Z" }),
        session("invalid-open", { createdAt: "2026-01-15T00:00:00Z" }),
      ],
      sessionMeta: {
        "opened-latest": { lastOpenedAt: "2027-01-15T08:00:00.000Z" },
        "invalid-open": { lastOpenedAt: "not-a-date" },
      },
      knownWorkspaces: [],
    });

    expect(ids(model.recents)).toEqual([
      "opened-latest",
      "created-latest",
      "tie-a",
      "tie-b",
      "invalid-open",
    ]);
  });

  it("keeps manual ordering effective inside recents", () => {
    const model = buildSidebarModel({
      sessions: [
        session("newer", { createdAt: "2026-03-01T00:00:00Z" }),
        session("second", { createdAt: "2026-01-01T00:00:00Z" }),
        session("first", { createdAt: "2026-01-01T00:00:00Z" }),
      ],
      sessionMeta: {
        first: { order: 10 },
        second: { order: 20 },
      },
      knownWorkspaces: [],
    });

    expect(ids(model.recents)).toEqual(["first", "second", "newer"]);
  });

  it("puts grouped sessions without cwd in virtual projects and ungrouped ones in recents", () => {
    const model = buildSidebarModel({
      sessions: [session("grouped"), session("ungrouped")],
      sessionMeta: { grouped: { group: "Remote work" } },
      knownWorkspaces: [],
    });

    expect(model.projects).toMatchObject([
      {
        id: "group:Remote work",
        cwd: null,
        sessions: [{ sessionId: "grouped" }],
      },
    ]);
    expect(ids(model.recents)).toEqual(["ungrouped"]);
  });

  it("files a chat in its private folder with the chats that have no project, named in plain words", () => {
    const folder = "/Users/me/Library/Application Support/AgenC-chats/oa-1";
    const outside: SessionInfo = { sessionId: "oa-1", cwd: folder, outsideAgent: "claude-code", privateFolder: true };
    // AgenC after the chat moved to it: same folder, also marked by the main process.
    const moved: SessionInfo = { sessionId: "core-1", cwd: folder, privateFolder: true };
    const model = buildSidebarModel({
      sessions: [outside, moved, session("other", { cwd: "/work/site" })],
      // Even a stray group or source folder never makes it a project.
      sessionMeta: { "oa-1": { group: "oa-1" }, "core-1": { sourceProjectCwd: folder } },
      knownWorkspaces: ["/work/site"],
    });
    expect(ids(model.recents)).toEqual(expect.arrayContaining(["oa-1", "core-1"]));
    expect(model.projects.map(project => project.name)).toEqual(["site"]);
    expect(PRIVATE_FOLDER_NAME).toBe("private folder");
    expect(sidebarSessionProject(outside, { group: "oa-1" })).toEqual({ id: folder, name: "private folder", cwd: folder });
    expect(sidebarSessionProject(moved, { sourceProjectCwd: folder })?.name).toBe("private folder");
    // Any other chat is named as before.
    expect(sidebarSessionProject({ cwd: folder }, undefined)?.name).toBe("oa-1");
  });

  it("adds exact-cwd projects discovered from grouped sessions after known paths", () => {
    const model = buildSidebarModel({
      sessions: [
        session("zeta", { cwd: "/unlisted/zeta" }),
        session("alpha", { cwd: "/unlisted/alpha" }),
      ],
      sessionMeta: {
        zeta: { group: "zeta" },
        alpha: { group: "alpha" },
      },
      knownWorkspaces: ["/known/first"],
    });

    expect(model.projects.map(({ id }) => id)).toEqual([
      "/known/first",
      "/unlisted/alpha",
      "/unlisted/zeta",
    ]);
  });
});
