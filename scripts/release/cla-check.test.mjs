import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const cla = require("./public-files/.github/scripts/cla-check.cjs");

const user = (login, id) => ({ login, id });
const commit = (author, sha = "abcdef1234") => ({ sha, author, commit: { author: { name: author ? author.login : "Someone" } } });
const sigs = (...ids) => ({ signedContributors: ids.map((id) => ({ name: `u${id}`, id, comment_id: 1, created_at: "2026-01-01T00:00:00Z", repoId: 9, pullRequestNo: 1 })) });

test("the signatures file of the old action still parses, an empty file is empty", () => {
  const old = JSON.stringify({ signedContributors: [{ name: "ann", id: 7, comment_id: 3, created_at: "2025-05-05T10:00:00Z", repoId: 99, pullRequestNo: 4 }] });
  assert.equal(cla.isSigned(cla.parseSignatures(old), user("ann", 7)), true);
  assert.deepEqual(cla.parseSignatures(""), { signedContributors: [] });
  assert.deepEqual(cla.parseSignatures(undefined), { signedContributors: [] });
  assert.throws(() => cla.parseSignatures("{}"));
  assert.throws(() => cla.parseSignatures("not json"));
});

test("a signature is matched by GitHub id, not by a renamed login", () => {
  assert.equal(cla.isSigned(sigs(7), user("new-name", 7)), true);
  assert.equal(cla.isSigned(sigs(7), user("ann", 8)), false);
});

test("only the exact sign sentence signs", () => {
  assert.equal(cla.isSignComment("I have read the AgenC Desktop CLA and I hereby sign it."), true);
  assert.equal(cla.isSignComment("  I have read the AgenC Desktop CLA and I hereby sign it.\n"), true);
  for (const body of ["i have read the agenc desktop cla and i hereby sign it.", "I have read the AgenC Desktop CLA and I hereby sign it", "Sure. I have read the AgenC Desktop CLA and I hereby sign it.", "", undefined]) {
    assert.equal(cla.isSignComment(body), false, String(body));
  }
  assert.equal(cla.isRecheckComment(" recheck "), true);
  assert.equal(cla.isRecheckComment("please recheck"), false);
});

test("every commit author must have signed, bots are skipped, repeats count once", () => {
  const commits = [commit(user("ann", 1)), commit(user("ann", 1)), commit(user("bob", 2)), commit(user("dependabot[bot]", 3))];
  const none = cla.evaluate(commits, sigs());
  assert.deepEqual(none.missing.map((u) => u.login), ["ann", "bob"]);
  assert.equal(none.ok, false);
  const one = cla.evaluate(commits, sigs(1));
  assert.deepEqual(one.missing.map((u) => u.login), ["bob"]);
  assert.equal(cla.evaluate(commits, sigs(1, 2)).ok, true);
  assert.equal(cla.evaluate([commit(user("github-actions[bot]", 4))], sigs()).ok, true);
});

test("a commit with no linked GitHub account blocks the check", () => {
  const result = cla.evaluate([commit(user("ann", 1)), commit(null, "deadbee1234")], sigs(1));
  assert.equal(result.ok, false);
  assert.deepEqual(result.unlinked, ["Someone"]);
  assert.deepEqual(result.missing, []);
  assert.equal(cla.statusFor(result).state, "failure");
});

test("a signature is added once and keeps the old entries and the field names", () => {
  const entry = cla.buildSignature({ user: user("bob", 2), comment: { id: 55, created_at: "2026-12-09T10:00:00Z" }, repoId: 99, pullRequestNo: 12 });
  assert.deepEqual(entry, { name: "bob", id: 2, comment_id: 55, created_at: "2026-12-09T10:00:00Z", repoId: 99, pullRequestNo: 12 });
  const first = cla.addSignature(sigs(1), entry);
  assert.equal(first.added, true);
  assert.deepEqual(first.signatures.signedContributors.map((e) => e.id), [1, 2]);
  const again = cla.addSignature(first.signatures, { ...entry, comment_id: 56 });
  assert.equal(again.added, false);
  assert.equal(again.signatures.signedContributors.length, 2);
});

test("comment and status say who must sign and how", () => {
  const result = cla.evaluate([commit(user("bob", 2))], sigs());
  const body = cla.buildComment(result);
  assert.ok(body.startsWith(cla.COMMENT_MARKER));
  assert.ok(body.includes("@bob"));
  assert.ok(body.includes(`> ${cla.SIGN_SENTENCE}`));
  assert.match(cla.statusFor(result).description, /bob/);
  const ok = cla.evaluate([commit(user("bob", 2))], sigs(2));
  assert.ok(cla.buildComment(ok).includes("All contributors have signed"));
  assert.equal(cla.statusFor(ok).state, "success");
  for (const text of [body, cla.buildComment(ok)]) assert.doesNotMatch(text, /—|\breal\b/i);
});

// A fake GitHub client for the run flow.
function fake({ signatures, commits, comments = [], pullUser = user("bob", 2) }) {
  const state = { file: signatures === undefined ? undefined : JSON.stringify(signatures), sha: "s1", writes: [], statuses: [], created: [], updated: [], conflicts: 0 };
  const github = {
    paginate: async (fn, args) => (fn === "commits" ? commits : comments),
    rest: {
      pulls: { get: async () => ({ data: { user: pullUser, head: { sha: "headsha" } } }), listCommits: "commits" },
      issues: { listComments: "comments",
        createComment: async (a) => { state.created.push(a.body); },
        updateComment: async (a) => { state.updated.push(a.body); } },
      repos: {
        getContent: async () => {
          if (state.file === undefined) throw Object.assign(new Error("nf"), { status: 404 });
          return { data: { type: "file", sha: state.sha, content: Buffer.from(state.file).toString("base64") } };
        },
        createOrUpdateFileContents: async (a) => {
          if (state.conflicts > 0) { state.conflicts -= 1; state.sha = "s2"; throw Object.assign(new Error("conflict"), { status: 409 }); }
          state.writes.push(a); state.file = Buffer.from(a.content, "base64").toString("utf8");
        },
        createCommitStatus: async (a) => { state.statuses.push(a); },
      },
    },
  };
  return { github, state };
}
const core = { notice() {}, setFailed(m) { throw new Error(m); } };
const prEvent = { eventName: "pull_request_target", repo: { owner: "o", repo: "r" }, payload: { action: "opened", pull_request: { number: 5 } } };
const commentEvent = (body, who) => ({ eventName: "issue_comment", repo: { owner: "o", repo: "r" },
  payload: { action: "created", issue: { number: 5, pull_request: {} }, comment: { id: 77, body, created_at: "2026-12-09T10:00:00Z", user: who }, repository: { id: 99 } } });

test("run: unsigned author gets a failing status and one comment, a second run edits it", async () => {
  const { github, state } = fake({ signatures: sigs(1), commits: [commit(user("bob", 2))] });
  await cla.run({ github, context: prEvent, core });
  assert.equal(state.statuses[0].state, "failure");
  assert.equal(state.statuses[0].sha, "headsha");
  assert.equal(state.created.length, 1);
  assert.equal(state.writes.length, 0);
  const again = fake({ signatures: sigs(1), commits: [commit(user("bob", 2))], comments: [{ id: 1, body: state.created[0] }] });
  await cla.run({ github: again.github, context: prEvent, core });
  assert.equal(again.state.created.length, 0);
  assert.equal(again.state.updated.length, 0);
});

test("run: the sign sentence records a signature on the signatures branch and turns the check green", async () => {
  const { github, state } = fake({ signatures: sigs(1), commits: [commit(user("ann", 1)), commit(user("bob", 2))] });
  await cla.run({ github, context: commentEvent(cla.SIGN_SENTENCE, user("bob", 2)), core });
  assert.equal(state.writes.length, 1);
  assert.equal(state.writes[0].branch, "cla-signatures");
  assert.equal(state.writes[0].path, "signatures/cla.json");
  assert.deepEqual(JSON.parse(state.file).signedContributors.map((e) => e.name), ["u1", "bob"]);
  assert.equal(state.statuses[0].state, "success");
});

test("run: the first signature creates the file, a write conflict is retried", async () => {
  const first = fake({ signatures: undefined, commits: [commit(user("bob", 2))] });
  await cla.run({ github: first.github, context: commentEvent(cla.SIGN_SENTENCE, user("bob", 2)), core });
  assert.equal(first.state.writes[0].sha, undefined);
  assert.equal(first.state.statuses[0].state, "success");
  const busy = fake({ signatures: sigs(), commits: [commit(user("bob", 2))] });
  busy.state.conflicts = 2;
  await cla.run({ github: busy.github, context: commentEvent(cla.SIGN_SENTENCE, user("bob", 2)), core });
  assert.equal(busy.state.writes.length, 1);
});

test("run: a stranger cannot sign for someone else, and a closed pull request is ignored", async () => {
  const { github, state } = fake({ signatures: sigs(), commits: [commit(user("bob", 2))] });
  await cla.run({ github, context: commentEvent(cla.SIGN_SENTENCE, user("eve", 66)), core });
  assert.equal(state.writes.length, 0);
  assert.equal(state.statuses[0].state, "failure");
  const closed = fake({ signatures: sigs(), commits: [commit(user("bob", 2))] });
  await cla.run({ github: closed.github, context: { ...prEvent, payload: { action: "closed", pull_request: { number: 5 } } }, core });
  assert.equal(closed.state.statuses.length, 0);
});

test("the workflow keeps to GitHub actions pinned by commit, least permissions, and no pull request checkout", () => {
  const text = readFileSync(new URL("./public-files/.github/workflows/cla.yml", import.meta.url), "utf8");
  const uses = [...text.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
  assert.ok(uses.length >= 2);
  for (const use of uses) assert.match(use, /^actions\/[a-z-]+@[0-9a-f]{40}$/, use);
  assert.match(text, /^permissions: \{\}$/m);
  assert.match(text, /pull_request_target/);
  assert.match(text, /issue_comment/);
  assert.doesNotMatch(text, /github\.event\.pull_request\.head|github\.head_ref|ref:\s/);
  assert.doesNotMatch(text, /actions: write|contributor-assistant/);
});
