"use strict";
// CLA check for the AgenC Desktop public repository. Run by .github/workflows/cla.yml through actions/github-script.
// It reads the signatures file on the cla-signatures branch, checks every commit author of a pull request,
// records a signature when a contributor comments the sign sentence, sets a commit status and keeps one comment.
// The script comes from the base branch. It never checks out or runs code from a pull request.

const SIGN_SENTENCE = "I have read the AgenC Desktop CLA and I hereby sign it.";
const RECHECK_WORD = "recheck";
const SIGNATURES_BRANCH = "cla-signatures";
const SIGNATURES_PATH = "signatures/cla.json";
const CLA_URL = "https://github.com/tetsuo-ai/agenc-desktop-source/blob/cla-v1.0/CLA.md";
const STATUS_CONTEXT = "CLA check";
const COMMENT_MARKER = "<!-- agenc-cla-check -->";
const ALLOWLIST = ["dependabot[bot]", "github-actions[bot]"];
const MAX_WRITE_TRIES = 5;

/** Reads the signatures file text. The format is the one contributor-assistant wrote, so old signatures still count. */
function parseSignatures(text) {
  if (text === undefined || text === null || String(text).trim() === "") return { signedContributors: [] };
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.signedContributors)) throw new Error("The signatures file has no signedContributors list.");
  return data;
}

function isAllowlisted(user) {
  return ALLOWLIST.includes(user.login);
}

function isSigned(signatures, user) {
  return signatures.signedContributors.some((entry) => entry && Number(entry.id) === Number(user.id));
}

/** Exact sentence only. Surrounding white space is the one thing we forgive. */
function isSignComment(body) {
  return typeof body === "string" && body.trim() === SIGN_SENTENCE;
}

function isRecheckComment(body) {
  return typeof body === "string" && body.trim() === RECHECK_WORD;
}

/**
 * Distinct people behind the commits. A commit whose author email is not linked to a GitHub account has no login,
 * so nobody can sign for it. It is reported as unlinked and blocks the check.
 */
function collectAuthors(commits) {
  const people = new Map();
  const unlinked = new Set();
  for (const commit of commits) {
    if (commit.author && commit.author.login) {
      people.set(commit.author.id, { login: commit.author.login, id: commit.author.id });
    } else {
      const git = (commit.commit && commit.commit.author) || {};
      unlinked.add(git.name || (commit.sha || "").slice(0, 7) || "unknown");
    }
  }
  return { people: [...people.values()], unlinked: [...unlinked] };
}

function evaluate(commits, signatures) {
  const { people, unlinked } = collectAuthors(commits);
  const needed = people.filter((user) => !isAllowlisted(user));
  const missing = needed.filter((user) => !isSigned(signatures, user));
  return { missing, unlinked, ok: missing.length === 0 && unlinked.length === 0 };
}

/** Adds a signature unless that GitHub id already signed. Returns the same object when nothing changed. */
function addSignature(signatures, entry) {
  if (isSigned(signatures, { id: entry.id })) return { signatures, added: false };
  return { signatures: { ...signatures, signedContributors: [...signatures.signedContributors, entry] }, added: true };
}

function buildSignature({ user, comment, repoId, pullRequestNo }) {
  return {
    name: user.login,
    id: user.id,
    comment_id: comment.id,
    created_at: comment.created_at,
    repoId,
    pullRequestNo,
  };
}

function buildComment(result) {
  if (result.ok) return `${COMMENT_MARKER}\nAll contributors have signed the CLA.`;
  const lines = [COMMENT_MARKER, "Thank you for the pull request. Before we can merge it, every commit author must sign the [AgenC Desktop CLA](" + CLA_URL + ") once."];
  if (result.missing.length > 0) {
    lines.push("", "Not signed yet: " + result.missing.map((user) => `@${user.login}`).join(", ") + ".");
    lines.push("", "To sign, reply to this pull request with exactly this sentence:", "", "> " + SIGN_SENTENCE);
    lines.push("", `After that, comment \`${RECHECK_WORD}\` if the check does not update.`);
  }
  if (result.unlinked.length > 0) {
    lines.push("", "Some commits have an author email that is not linked to a GitHub account (" + result.unlinked.join(", ") + "). Add that email to your GitHub account or rewrite the commits with a linked email, then push again.");
  }
  return lines.join("\n");
}

function statusFor(result) {
  if (result.ok) return { state: "success", description: "All contributors have signed the CLA." };
  const names = result.missing.map((user) => user.login).join(", ");
  const text = result.missing.length > 0 ? `CLA not signed by: ${names}` : "A commit author is not linked to a GitHub account.";
  return { state: "failure", description: text.slice(0, 140) };
}

async function readSignatures(github, owner, repo) {
  try {
    const { data } = await github.rest.repos.getContent({ owner, repo, path: SIGNATURES_PATH, ref: SIGNATURES_BRANCH });
    if (Array.isArray(data) || data.type !== "file") throw new Error(`${SIGNATURES_PATH} is not a file.`);
    return { signatures: parseSignatures(Buffer.from(data.content, "base64").toString("utf8")), sha: data.sha };
  } catch (error) {
    if (error.status === 404) return { signatures: parseSignatures(""), sha: undefined };
    throw error;
  }
}

/** Writes the signature, reading again and retrying when another run changed the file first. */
async function recordSignature({ github, owner, repo, entry }) {
  for (let attempt = 1; attempt <= MAX_WRITE_TRIES; attempt += 1) {
    const { signatures, sha } = await readSignatures(github, owner, repo);
    const next = addSignature(signatures, entry);
    if (!next.added) return next.signatures;
    try {
      await github.rest.repos.createOrUpdateFileContents({
        owner, repo, path: SIGNATURES_PATH, branch: SIGNATURES_BRANCH, sha,
        message: `CLA signature of ${entry.name} (pull request #${entry.pullRequestNo})`,
        content: Buffer.from(JSON.stringify(next.signatures, null, 2) + "\n", "utf8").toString("base64"),
      });
      return next.signatures;
    } catch (error) {
      if ((error.status === 409 || error.status === 422) && attempt < MAX_WRITE_TRIES) continue;
      throw error;
    }
  }
  throw new Error("Could not write the signature.");
}

async function upsertComment({ github, owner, repo, number, body }) {
  const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number, per_page: 100 });
  const mine = comments.find((comment) => typeof comment.body === "string" && comment.body.startsWith(COMMENT_MARKER));
  if (mine) {
    if (mine.body !== body) await github.rest.issues.updateComment({ owner, repo, comment_id: mine.id, body });
    return;
  }
  await github.rest.issues.createComment({ owner, repo, issue_number: number, body });
}

async function run({ github, context, core }) {
  const { owner, repo } = context.repo;
  const event = context.eventName;
  let number;
  let signatures;

  if (event === "pull_request_target") {
    number = context.payload.pull_request.number;
    if (context.payload.action === "closed") return;
  } else if (event === "issue_comment") {
    if (!context.payload.issue.pull_request) return;
    number = context.payload.issue.number;
    if (context.payload.action !== "created") return;
  } else {
    core.setFailed(`Unexpected event ${event}.`);
    return;
  }

  const { data: pull } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  const commits = await github.paginate(github.rest.pulls.listCommits, { owner, repo, pull_number: number, per_page: 100 });
  const authors = collectAuthors(commits).people;

  if (event === "issue_comment" && isSignComment(context.payload.comment.body)) {
    const user = context.payload.comment.user;
    if (authors.some((author) => author.id === user.id) || pull.user.id === user.id) {
      signatures = await recordSignature({
        github, owner, repo,
        entry: buildSignature({ user, comment: context.payload.comment, repoId: context.payload.repository.id, pullRequestNo: number }),
      });
    }
  }
  if (!signatures) signatures = (await readSignatures(github, owner, repo)).signatures;

  const result = evaluate(commits, signatures);
  const status = statusFor(result);
  await github.rest.repos.createCommitStatus({ owner, repo, sha: pull.head.sha, context: STATUS_CONTEXT, ...status, target_url: CLA_URL });
  await upsertComment({ github, owner, repo, number, body: buildComment(result) });
  if (!result.ok) core.notice(status.description);
}

module.exports = {
  SIGN_SENTENCE, RECHECK_WORD, SIGNATURES_BRANCH, SIGNATURES_PATH, STATUS_CONTEXT, COMMENT_MARKER, ALLOWLIST,
  parseSignatures, isAllowlisted, isSigned, isSignComment, isRecheckComment, collectAuthors, evaluate,
  addSignature, buildSignature, buildComment, statusFor, readSignatures, recordSignature, upsertComment, run,
};
