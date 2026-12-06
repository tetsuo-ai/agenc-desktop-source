import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ChatTransfers } from "../src/main/chatTransfer.js";
import {
  hasOldTitle, oldTitleMessages, renamedTitle, titleFromPrompt, updateSessionMeta, withAgentTitles, withRetitledOldChats, type SessionMetaMap,
} from "../src/renderer/src/sessionMeta.js";
import type { TranscriptEntry } from "../src/shared/types.js";
import { agentTitle, oldAutomaticTitles, retitledOldChat } from "../src/shared/chatTitle.js";
import { COMPOSER_MODES, stripModePrefixes } from "../src/renderer/src/components/composerModes.js";

const COMPOSER_PLAN_PREFIX = COMPOSER_MODES.find(mode => mode.key === "plan")?.prefix ?? "";

// A chat's title from its first message, cut here with no model: the main request in about six words.
describe("a chat's short title from its first message", () => {
  it("names a job by what it asks for and never stops on a count (rt16-a 6)", () => {
    // rt16-a 6: "Take job that asks for one" stopped mid-phrase.
    expect(titleFromPrompt("Take the job on the Market that asks for one short sentence about the sea.")).toBe("Take job for one short sentence");
    expect(titleFromPrompt("Take the job that asks for a bakery slogan")).toBe("Take job for bakery slogan");
    expect(titleFromPrompt("Write a script that renames every photo in my downloads folder by date")).toBe("Write script that renames every photo");
    expect(titleFromPrompt("Find the jobs that pay for some extra careful proofreading work today")).not.toMatch(/ some$/u);
  });
  it("keeps the main request of a long instruction, not its whole first line", () => {
    // The message behind a tester's header of 2026-11-19, and the header itself.
    expect(titleFromPrompt("Create a file named grok-check.txt containing the word hello, then run the command ls in this folder and tell me what you see."))
      .toBe("Create grok-check.txt and run ls");
    expect(titleFromPrompt("Create a file named grok-check.txt containing the word hello, then run the command ls in this"))
      .toBe("Create grok-check.txt and run ls");
    expect(titleFromPrompt("I need you to refactor the authentication module so that it uses JWT tokens instead of sessions, update all the tests, and make sure the CI passes."))
      .toBe("Refactor the authentication module");
    expect(titleFromPrompt("Okay so now I want to build a todo app with React and TypeScript")).toBe("Build todo app with React");
    expect(titleFromPrompt("Create a file named notes.txt. Then run ls.")).toBe("Create notes.txt and run ls");
    expect(titleFromPrompt("Can you look at the failing test in tests/auth.test.ts and fix it?")).toBe("Look at failing test in auth.test.ts");
  });

  it("names a Market request by what it asks for, never \"On Market\" (rt12-b)", () => {
    // The owner's sweep 12 prompt: every chat was titled "On Market", so "... in On Market" named none of them.
    expect(titleFromPrompt("On the Market, post a request for one short sentence about the sea, paying $0.10.")).toBe("Post: one sentence about the sea");
    expect(titleFromPrompt("On the Market, post a request for one short sentence about the sea, paying $0.10. After that, run the shell command date"))
      .toBe("Post: one sentence about the sea");
    expect(titleFromPrompt("Post a request on the Market for a poem about rain, paying $0.10.")).toBe("Post: a poem about rain");
    expect(titleFromPrompt("Use Market to post a job for a logo sketch")).toBe("Post: a logo sketch");
    expect(titleFromPrompt("On Market, hire someone to write a haiku about bread for $0.20.")).toBe("Hire: write a haiku about bread");
    expect(titleFromPrompt("On the market, offer my service for code reviews at $5")).toBe("Offer: code reviews");
    expect(titleFromPrompt("On AgenC Market, post a request: a haiku about bread, paying $0.25, then tell me what it cost")).toBe("Post: a haiku about bread");
    // rt14-b: a title names the thing, without "called".
    expect(titleFromPrompt("Offer a service on the Market called Sea haiku: one short haiku about the sea, $0.20 per hire, delivered within 1 hour.")).toBe("Offer: Sea haiku");
    expect(titleFromPrompt("On the Market, offer a service named Bread poems, $0.10 per hire")).toBe("Offer: Bread poems");
    expect(titleFromPrompt("On the Market, post a request titled Sea line, paying $0.10")).toBe("Post: Sea line");
    // rt15-a: a hire names the service, paid work is "Find paid work", and no title is "On Market" or ends "on Market".
    expect(titleFromPrompt("On the Market, hire the Haiku Writer service for one haiku about a mountain. Pay from My assistant.")).toBe("Hire: Haiku Writer");
    expect(titleFromPrompt("On the Market, hire Sea poem for a poem about waves")).toBe("Hire: Sea poem");
    expect(titleFromPrompt("Hire the Sea poem service on the Market for one poem about waves, paid from your own money.")).toBe("Hire: Sea poem");
    expect(titleFromPrompt("Find paid work on the Market and take the job that asks for one short sentence about the sea.")).toBe("Find paid work");
    expect(titleFromPrompt("Find paid work on Market")).toBe("Find paid work");
    expect(titleFromPrompt("On the Market, find paid work and take one job")).toBe("Find paid work");
    expect(titleFromPrompt("Look for paid jobs on AgenC Market")).toBe("Find paid jobs");
    expect(titleFromPrompt("On the Market, check my open jobs and tell me what they pay")).toBe("Check my open jobs");
    expect(titleFromPrompt("Show my jobs on the Market")).toBe("Show my jobs");
    // Not a Market request: cut as before.
    expect(titleFromPrompt("Make a request for help with the build")).toBe("Make request for help with build");
    expect(titleFromPrompt("Hire someone to fix my sink")).toBe("Hire someone to fix my sink");
    expect(titleFromPrompt("Find the bug in parser.ts")).toBe("Find the bug in parser.ts");
  });

  it("drops greetings and filler, and reads past a greeting line", () => {
    expect(titleFromPrompt("Hey Claude,\n\nCan you add dark mode to the settings page? The toggle should live next to the theme picker."))
      .toBe("Add dark mode to settings page");
    expect(titleFromPrompt("help me debug this")).toBe("Debug this");
    expect(titleFromPrompt("Hello! How are you?")).toBe("How are you");
    expect(titleFromPrompt("hi")).toBe("Hi");
  });

  it("titles a question by what it asks", () => {
    expect(titleFromPrompt("What's the difference between a process and a thread in Linux?")).toBe("Process vs thread in Linux");
    expect(titleFromPrompt("Can you please explain how the garbage collector works in Go?")).toBe("Explain how garbage collector works");
    expect(titleFromPrompt("How do I center a div in CSS?")).toBe("Center a div in CSS");
    expect(titleFromPrompt("Is it possible to run two daemons at once?")).toBe("Run two daemons at once");
    expect(titleFromPrompt("Tell me what files are in this folder")).toBe("What files are in this folder");
  });

  it("names a pasted path by its file and a link by what it points at", () => {
    expect(titleFromPrompt("Why does /Users/me/projects/app/src/server.ts crash on startup?")).toBe("Why does server.ts crash on startup");
    expect(titleFromPrompt("Write tests for src/utils/format.ts")).toBe("Write tests for format.ts");
    expect(titleFromPrompt("Review https://github.com/tetsuo-ai/agenc-desktop-source/pull/518")).toBe("Review PR 518");
    expect(titleFromPrompt("Summarize https://example.com/blog/how-ai-agents-work for me")).toBe("Summarize how-ai-agents-work");
    expect(titleFromPrompt("https://github.com/tetsuo-ai/agenc-desktop-source/issues/42")).toBe("Issue 42");
  });

  it("reads the words around code, and keeps code alone as written", () => {
    expect(titleFromPrompt("```python\ndef add(a, b):\n    return a - b\n```\nWhy does this return the wrong result?"))
      .toBe("Why does this return wrong result");
    expect(titleFromPrompt("```\nnpm ERR! code ERESOLVE\n```")).toBe("npm ERR! code ERESOLVE");
  });

  it("reads a line of code inside a request, and never ends on a sign", () => {
    // A Goal in the lead's test app, 2026-11-20: its title was "Add line export const two =".
    expect(titleFromPrompt("Add the line export const two = 2; to src/index.js and nothing else.")).toBe("Add export const two to index.js");
    // A line of code that fits keeps its value without its semicolon; a sign is not a word.
    expect(titleFromPrompt("Remove const x = 1; from app.js")).toBe("Remove const x = 1 from app.js");
    expect(titleFromPrompt("Change x = 1 to x = 2 in settings.py")).toBe("Change x = 1 to x = 2");
    expect(titleFromPrompt("What does x += 1; do in this loop")).toBe("What does x += 1 do");
    expect(titleFromPrompt("Add the line console.log(x); to main.js")).toBe("Add console.log(x) to main.js");
    // "a" next to a sign is a name in code, not an article to drop.
    expect(titleFromPrompt("Set total = a + b; in cart.js before the tax step")).toBe("Set total = a + b in cart.js");
    // A semicolon before a new request still starts it; a stop inside quotes or brackets is no place to cut.
    expect(titleFromPrompt("Create notes.txt; then run ls")).toBe("Create notes.txt and run ls");
    expect(titleFromPrompt("Explain what 'foo: bar' means in config.yaml")).toBe("Explain what foo: bar means");
    // Never on "=", "+", ":", "-", an opening bracket or a quote: the title ends before it.
    for (const [message, title] of [
      ["Set the total =", "Set the total"],
      ["Add 2 +", "Add 2"],
      ["Rename the key to user-", "Rename the key to user"],
      ["Call print(", "Call print"],
      ["Fix the crash (it happens when the user logs in twice)", "Fix crash"],
      ["Write a function sum(a, b) that returns a + b and test it with many inputs", "Write function sum(a, b) that returns"],
    ] as const) expect(titleFromPrompt(message), message).toBe(title);
    for (const message of [
      "Add the line import { useState } from 'react'; to App.tsx",
      "Please add export const MAX_RETRIES = 5; to the config module of the backend service",
      "Fix \"Cannot read property of undefined\" in List.tsx when the list is empty",
      "Add a test for parse(\"x\" and run it",
      "Update the line PORT = 8080 in .env and restart",
    ]) expect(titleFromPrompt(message), message).not.toMatch(/[=+:\-([{<"'`“‘]$/u);
    // Signs that belong to a name stay.
    expect(titleFromPrompt("Write it in C++")).toBe("Write it in C++");
  });

  it("works in other languages", () => {
    expect(titleFromPrompt("Por favor, crea un archivo llamado notas.txt con la palabra hola y luego ejecuta ls")).toBe("Crea notas.txt y ejecuta ls");
    expect(titleFromPrompt("busca la historia de cuba")).toBe("Busca la historia de cuba");
    expect(titleFromPrompt("Kannst du bitte die Datei README.md aktualisieren und die Tests ausführen?")).toBe("Die Datei README.md aktualisieren");
    expect(titleFromPrompt("请帮我写一个Python脚本来解析CSV文件，然后生成图表")).toBe("写一个Python脚本来解析CSV文件");
    expect(titleFromPrompt("このエラーを直してください：TypeError: undefined is not a function")).toBe("このエラーを直して");
  });

  it("leaves no quotes, no shouting and nothing hanging at the end", () => {
    expect(titleFromPrompt("Rename 'foo' to \"bar\" in utils.py")).toBe("Rename foo to bar in utils.py");
    expect(titleFromPrompt("FIX THE BUILD NOW")).toBe("Fix the build now");
    const messages = [
      "Create a file named grok-check.txt containing the word hello, then run the command ls in this folder and tell me what you see.",
      "Plan the migration of our Postgres database to version 17 including downtime estimates",
      "Fix the login bug, it fails on Safari when the password has a space",
      "Write a function that parses dates and returns ISO strings",
      "explain this error: TypeError: Cannot read properties of undefined (reading 'map')",
      "Look at https://www.youtube.com/watch?v=abc and summarize it",
    ];
    for (const message of messages) {
      const title = titleFromPrompt(message);
      expect(title.split(" ").length, title).toBeLessThanOrEqual(6);
      expect(title, title).not.toMatch(/[.,;:!?…"“”`]$|["“”`]/u);
      expect(title[0], title).toBe(title[0]!.toUpperCase());
    }
  });

  it("is empty when the message has no words", () => {
    expect(titleFromPrompt("")).toBe("");
    expect(titleFromPrompt("  \n\n  ")).toBe("");
  });
});

// An agent's own title, as its stream gave it (Grok Build 1.0.89 and Hermes Agent 0.23.2, 2026-11-19), cleaned.
describe("an agent's own title for its chat", () => {
  it("keeps the agent's words", () => {
    expect(agentTitle("Create grok-check.txt then list directory contents")).toBe("Create grok-check.txt then list directory contents");
    expect(agentTitle("Create file and list folder")).toBe("Create file and list folder");
  });

  it("is no title when the agent cut it short with an ellipsis: that is a slice of the message", () => {
    expect(agentTitle("Create a file named grok-check.txt containing…")).toBeNull();
    expect(agentTitle("Create a file named grok-check.txt containing...")).toBeNull();
  });

  it("drops quotes and end punctuation, reads title case as a sentence and stops a long one", () => {
    expect(agentTitle("\"Fix Login Bug In Auth.ts\"")).toBe("Fix login bug in Auth.ts");
    expect(agentTitle("  Summarize the quarterly report for the finance team and send it to everyone today.  "))
      .toBe("Summarize the quarterly report for the finance team");
    expect(agentTitle("Probe name set in Claude Code\nsecond line")).toBe("Probe name set in Claude Code");
  });

  it("names a Market request by what it asks for, never ending \"on Market\" (rt15-a, rt15-b: Claude Code)", () => {
    expect(agentTitle("Hire Sea poem service on Market")).toBe("Hire: Sea poem");
    expect(agentTitle("Hire Sea haiku service on Market")).toBe("Hire: Sea haiku");
    expect(agentTitle("Hire the Haiku Writer service on the Market")).toBe("Hire: Haiku Writer");
    expect(agentTitle("Offer Sea haiku service on AgenC Market")).toBe("Offer: Sea haiku");
    expect(agentTitle("Find paid work on the Market")).toBe("Find paid work");
    expect(agentTitle("Post sea sentence request on Market")).toBe("Post sea sentence request");
    expect(agentTitle("On Market: hire a haiku writer")).toBe("Hire a haiku writer");
    // A title that is only the place is no title: Desktop's own cut from the message stays.
    expect(agentTitle("On Market")).toBeNull();
    expect(agentTitle("On the Market")).toBeNull();
    // Market as a word of the title, not where a request goes.
    expect(agentTitle("Stock market analysis")).toBe("Stock market analysis");
  });

  it("is no title when there is none", () => {
    expect(agentTitle("")).toBeNull();
    expect(agentTitle("   ")).toBeNull();
    expect(agentTitle(null)).toBeNull();
    expect(agentTitle(42)).toBeNull();
  });
});

// The renderer's side: the session list's agent titles into the saved titles of the chats on the sidebar.
describe("the order of a chat's names", () => {
  const grok = { sessionId: "oa-grok", title: "Create grok-check.txt then list directory contents" };
  it("an agent's title replaces the first message's, never a rename, an old chat's title, or a chat with no title", () => {
    const map: SessionMetaMap = {
      "oa-grok": { title: "Create grok-check.txt and run ls", titleSource: "prompt", pinned: true },
      "oa-renamed": { title: "Login check", titleSource: "person" },
      "oa-old": { title: "Create a file named grok-check.txt containing the word hello, then run the command ls in this" },
    };
    const next = withAgentTitles(map, [grok, { ...grok, sessionId: "oa-renamed" }, { ...grok, sessionId: "oa-old" },
      { ...grok, sessionId: "oa-unlisted" }, { sessionId: "core-1" }]);
    expect(next["oa-grok"]).toEqual({ title: "Create grok-check.txt then list directory contents", titleSource: "agent", pinned: true });
    expect(next["oa-renamed"]).toBe(map["oa-renamed"]);
    expect(next["oa-old"]).toBe(map["oa-old"]);
    // A chat the sidebar does not keep gets no saved row from its agent's title.
    expect(next["oa-unlisted"]).toBeUndefined();
  });

  it("is the same map when nothing changes, so the list re-renders for nothing", () => {
    const map: SessionMetaMap = { "oa-grok": { title: "Create grok-check.txt then list directory contents", titleSource: "agent" } };
    expect(withAgentTitles(map, [grok, { sessionId: "core-1" }])).toBe(map);
  });

  it("a delegated job's chat keeps saying it is a job when its agent names it", () => {
    const map: SessionMetaMap = { "oa-job": { title: "Codex job: Fix login bug", titleSource: "prompt", titlePrefix: "Codex job: " } };
    const next = withAgentTitles(map, [{ sessionId: "oa-job", title: "Fix the login form validation" }]);
    expect(next["oa-job"]).toEqual({ title: "Codex job: Fix the login form validation", titleSource: "agent", titlePrefix: "Codex job: " });
    // The same title again changes nothing.
    expect(withAgentTitles(next, [{ sessionId: "oa-job", title: "Fix the login form validation" }])).toBe(next);
  });

  it("a rename, then the agent's title again: the person's name stays", () => {
    let map: SessionMetaMap = { "oa-grok": { title: titleFromPrompt("Create a file named grok-check.txt containing the word hello"), titleSource: "prompt" } };
    map = withAgentTitles(map, [grok]);
    expect(map["oa-grok"]?.titleSource).toBe("agent");
    map = updateSessionMeta(map, "oa-grok", renamedTitle("Login check"));
    map = withAgentTitles(map, [{ ...grok, title: "Another title from the agent" }]);
    expect(map["oa-grok"]).toEqual({ title: "Login check", titleSource: "person" });
  });
});

// Chats titled by older builds: re-titled once, only when the saved title is exactly that build's cut of the chat's
// own first message.
describe("an old chat's title", () => {
  const OWNER = "Create a file named grok-check.txt containing the word hello, then run the command ls in this folder and tell me what you see.";
  const OLD = "Create a file named grok-check.txt containing the word hello, then run the command ls in this";

  it("the older build's cut of its own first message becomes the short title, cut from the message", () => {
    expect(oldAutomaticTitles(OWNER)[0]).toBe(OLD);
    expect(retitledOldChat({ title: OLD }, OWNER)).toEqual({ title: "Create grok-check.txt and run ls", titleSource: "prompt" });
    // The cut of August 16 to 21, with its baked ellipsis, and a whole short first line.
    const login = "Fix the login bug where the password field rejects spaces";
    expect(oldAutomaticTitles(login)[1]).toBe("Fix the login bug where the password…");
    expect(retitledOldChat({ title: "Fix the login bug where the password…" }, login)).toEqual({ title: titleFromPrompt(login), titleSource: "prompt" });
    expect(retitledOldChat({ title: "busca la historia de cuba", pinned: true } as never, "busca la historia de cuba"))
      .toEqual({ title: "Busca la historia de cuba", titleSource: "prompt" });
    // A message sent with a mode: the older build cut the words after the mode's instruction.
    const planned = `${COMPOSER_PLAN_PREFIX}Add tests for the date parser and fix what fails`;
    expect(retitledOldChat({ title: "Add tests for the date parser and fix what fails" }, planned, stripModePrefixes))
      .toEqual({ title: titleFromPrompt("Add tests for the date parser and fix what fails"), titleSource: "prompt" });
    // Builds before the prefix was taken off cut the mode's instruction itself: the person's words replace it.
    expect(retitledOldChat({ title: oldAutomaticTitles(planned)[0]! }, planned, stripModePrefixes))
      .toEqual({ title: titleFromPrompt("Add tests for the date parser and fix what fails"), titleSource: "prompt" });
  });

  it("a renamed chat keeps its name", () => {
    expect(retitledOldChat({ title: "Login work" }, OWNER)).toBeNull();
    expect(retitledOldChat({ title: "Grok check" }, OWNER)).toBeNull();
  });

  it("a title that only looks like the cut stays as it is", () => {
    for (const title of [
      `${OLD} folder`, OLD.slice(0, -5), OLD.toLowerCase(), `${OLD}.`, ` ${OLD}`, `${OLD}…`, OWNER,
    ]) expect(retitledOldChat({ title }, OWNER), title).toBeNull();
  });

  it("titles from this build are never touched, and a chat without a title or a first message neither", () => {
    for (const titleSource of ["prompt", "agent", "person"] as const) expect(retitledOldChat({ title: OLD, titleSource }, OWNER)).toBeNull();
    expect(retitledOldChat(undefined, OWNER)).toBeNull();
    expect(retitledOldChat({}, OWNER)).toBeNull();
    expect(retitledOldChat({ title: OLD }, undefined)).toBeNull();
  });

  it("over the saved map: only those chats change, once; then their agent's own title may replace it", () => {
    const map: SessionMetaMap = {
      "oa-old": { title: OLD, pinned: true },
      "oa-renamed": { title: "Login work" },
      "oa-new": { title: "Create grok-check.txt and run ls", titleSource: "prompt" },
    };
    const next = withRetitledOldChats(map, { "oa-old": OWNER, "oa-renamed": OWNER, "oa-new": OWNER, "oa-gone": OWNER }, [], stripModePrefixes);
    expect(next["oa-old"]).toEqual({ title: "Create grok-check.txt and run ls", titleSource: "prompt", pinned: true });
    expect(next["oa-renamed"]).toBe(map["oa-renamed"]);
    expect(next["oa-new"]).toBe(map["oa-new"]);
    expect(next["oa-gone"]).toBeUndefined();
    expect(withRetitledOldChats(next, { "oa-old": OWNER }, [])).toBe(next);
    expect(hasOldTitle(map["oa-old"])).toBe(true);
    expect(hasOldTitle(next["oa-old"])).toBe(false);
    expect(withAgentTitles(next, [{ sessionId: "oa-old", title: "Create grok-check.txt then list directory" }])["oa-old"]?.title)
      .toBe("Create grok-check.txt then list directory");
  });

  it("an old chat whose agent already named it takes the agent's title as it is re-titled", () => {
    // Hermes Agent's chat as seen live: the old cut saved, its own title already in the session list.
    const map: SessionMetaMap = { "oa-hermes": { title: OLD }, "oa-other": { title: "Create grok-check.txt and run ls", titleSource: "prompt" } };
    const listed = [{ sessionId: "oa-hermes", title: "Create file and list folder #2" }, { sessionId: "oa-other", title: "Other title" }];
    const next = withRetitledOldChats(map, { "oa-hermes": OWNER }, listed, stripModePrefixes);
    expect(next["oa-hermes"]).toEqual({ title: "Create file and list folder #2", titleSource: "agent" });
    // Only the chats it re-titled: the others wait for the list's own pass.
    expect(next["oa-other"]).toBe(map["oa-other"]);
  });
});

// A chat moved to another agent shows the earlier chats' messages above its own, and an older build gave it the title
// of the chat it came from. Built from the lead's test app (2026-11-19 data, read 2026-11-20).
describe("an old chat moved to another agent", () => {
  const GROK = "oa-a08bf3aa-ddcc-4d39-af13-dc67c6c9f520";
  const OPENCODE = "oa-84799d6f-f213-43f3-9fbe-a4b5af560d80";
  const HERMES = "oa-5ceef091-f2b8-410c-a2a5-971734dcf916";
  const FIRST = "Create a file named grok-check.txt containing the word hello, then run the command ls in this folder, then reply with DONE and the file names you saw.";
  const SAVED = "Create a file named grok-check.txt containing the word hello, then run the command ls in this";
  const user = (text: string): TranscriptEntry => ({ id: `user-${text.length}`, role: "user", text });
  const said = (text: string): TranscriptEntry => ({ id: `said-${text.length}`, role: "assistant", text });

  /** The app's reads over a real transfer store: `moves` as the switch copies them, and outside chats' own first messages. */
  async function reads(moves: readonly (readonly [string, string, readonly TranscriptEntry[]])[], own: Readonly<Record<string, string>>) {
    const dir = await mkdtemp(join(tmpdir(), "chat-title-"));
    const transfers = new ChatTransfers(dir);
    for (const [target, source, entries] of moves) await transfers.copy(target, { snapshot: { schemaVersion: 2, sessionId: source, entries } });
    const asked: string[] = [];
    return {
      dir,
      asked,
      read: {
        outsideChatFirstMessages: async (ids: readonly string[]) => Object.fromEntries(ids.flatMap(id => own[id] === undefined ? [] : [[id, own[id]!]])),
        chatHistory: (id: string) => { asked.push(id); return transfers.read(id); },
      },
    };
  }

  it("Grok's chat moved to OpenCode, then to Hermes Agent: both take the short title of Grok's first message", async () => {
    // OpenCode's chat has no message of its own; Hermes Agent's first one is "hi". Each move copied the older build's
    // cut of Grok's first message, which is what both chats show first. Grok's own chat was re-titled already.
    const { dir, read } = await reads([
      [OPENCODE, GROK, [user(FIRST), said("I'll create `grok-check.txt` with the word hello, then list this folder."), said("DONE\n\ngrok-check.txt")]],
      [HERMES, OPENCODE, []],
    ], { [GROK]: FIRST, [HERMES]: "hi" });
    try {
      const map: SessionMetaMap = {
        [GROK]: { title: "Create grok-check.txt and run ls", titleSource: "prompt", archived: true },
        [OPENCODE]: { title: SAVED, archived: true, continuedChat: true, lineage: { parent: GROK, relation: "transfer" } },
        [HERMES]: { title: SAVED, continuedChat: true, lineage: { parent: OPENCODE, relation: "transfer" } },
      };
      const next = withRetitledOldChats(map, await oldTitleMessages(read, [OPENCODE, HERMES], map), [], stripModePrefixes);
      expect(next[HERMES]).toEqual({ ...map[HERMES], title: "Create grok-check.txt and run ls", titleSource: "prompt" });
      expect(next[OPENCODE]).toEqual({ ...map[OPENCODE], title: "Create grok-check.txt and run ls", titleSource: "prompt" });
      expect(next[GROK]).toBe(map[GROK]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("the lead's other moved chats: a copied cut is re-titled, a copied rename and a title from nowhere stay", async () => {
    const codex = "oa-b955a839-92e1-4dd0-a7a2-d283c3c9e181";
    const claude = "oa-9e98eb51-90db-4ceb-a7d3-0ed03047b9e0";
    const grok = "oa-6bd3aee8-b1e6-4d86-ae57-16a0a00c21ad";
    const renamedRoot = "oa-ea41369a-8db5-44ad-b3b1-d6537a156497";
    const renamedMove = "oa-cf4ad7bc-8006-48bd-a210-494b92a7da10";
    const emptyRoot = "oa-ff2f6738-c8fd-49e6-b104-1293bb9375ba";
    const emptyMove = "oa-88a4415b-857f-41a1-9bba-d8fb135e1d98";
    // A Core chat Desktop never titled, moved to Codex: the older build cut the Codex chat's own first message.
    const untitledCore = "conv-untitled";
    const fromUntitled = "oa-from-untitled";
    const login = "Fix the login bug where the password field rejects spaces";
    // And a Core chat moved from an outside chat: its earlier chat is read the same way.
    const coreMove = "conv-moved";
    // And an outside chat never moved: its own first message, and no earlier chats asked for.
    const plain = "oa-plain";
    const { dir, read, asked } = await reads([
      [claude, codex, [user("lets make some money dude"), said("Here are a few ideas.")]],
      [grok, claude, [user("hi"), said("Hi.")]],
      [renamedMove, renamedRoot, [user("hi"), said("Hello.")]],
      [emptyMove, emptyRoot, []],
      [fromUntitled, untitledCore, [user("what is in this folder"), said("Three files.")]],
      [coreMove, codex, [user("lets make some money dude"), said("Here are a few ideas.")]],
    ], { [claude]: "hi", [grok]: "hi", [renamedMove]: "what can u build", [emptyMove]: "hi", [fromUntitled]: login, [plain]: "lets make some money dude" });
    try {
      const moved = (parent: string, title: string) => ({ title, continuedChat: true, lineage: { parent, relation: "transfer" as const } });
      const map: SessionMetaMap = {
        [claude]: moved(codex, "lets make some money dude"),
        [grok]: moved(claude, "lets make some money dude"),
        [renamedMove]: moved(renamedRoot, "use opus 5.5"),
        [emptyMove]: moved(emptyRoot, "grok sell the amount of"),
        [fromUntitled]: moved(untitledCore, "Fix the login bug where the password field rejects spaces"),
        [coreMove]: moved(codex, "lets make some money dude"),
        [plain]: { title: "lets make some money dude" },
      };
      const ids = Object.keys(map);
      const next = withRetitledOldChats(map, await oldTitleMessages(read, ids, map), [], stripModePrefixes);
      for (const id of [claude, grok, coreMove, plain]) expect(next[id], id).toEqual({ ...map[id], title: "Make some money dude", titleSource: "prompt" });
      expect(asked.sort()).toEqual(ids.filter(id => id !== plain).sort());
      expect(next[fromUntitled]).toEqual({ ...map[fromUntitled], title: titleFromPrompt(login), titleSource: "prompt" });
      expect(next[renamedMove]).toBe(map[renamedMove]);
      expect(next[emptyMove]).toBe(map[emptyMove]);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
