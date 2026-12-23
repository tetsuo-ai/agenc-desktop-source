import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom } from "../../../../../tests/helpers/mini-dom.js";
import { MarketError } from "../../market.js";
import { ReadyToPost, usePostList } from "./ReadyToPost.js";
import type { PreparedPost } from "./postList.js";

/** In-memory purchase book and wallet, so the real hook, component and
 * postAll run end to end; only the store and the wallet calls are mocked. */
const mocks = vi.hoisted(() => ({
  books: new Map<string, unknown>(),
  handler: (async () => { throw new Error("no wallet handler set"); }) as
    (method: string, params: Record<string, unknown>) => Promise<unknown>,
}));

vi.mock("../../market.js", async importOriginal => ({
  ...await importOriginal<typeof import("../../market.js")>(),
  marketCall: (method: string, params: Record<string, unknown>) => mocks.handler(method, params),
}));

vi.mock("./marketDraftStore.js", async importOriginal => ({
  ...await importOriginal<typeof import("./marketDraftStore.js")>(),
  editBook: async (scope: string, change: (book: never) => void) => {
    const book = structuredClone(mocks.books.get(scope) ?? { drafts: {}, pending: null }) as never;
    change(book);
    mocks.books.set(scope, structuredClone(book));
    return structuredClone(book);
  },
}));

const SCOPE = "test:main";
const COST = { sol: "1500000", usdCents: 150, usdc: "0", reward: "1000000", back: "400000" };

function row(id: string, title: string, posted = false): PreparedPost {
  return {
    revision: "rev-" + id,
    at: Date.now(),
    fields: {
      request: title, criteria: "", date: "", reviewText: "1", reviewUnit: "86400",
      reward: "1.00", usdc: false, days: "7", slots: "1", reputation: "0", mask: "1", fileNames: "",
    },
    cost: { ...COST },
    last: { id: "last-" + id, jobId: "lastjob-" + id },
    ...(posted && { posted: true }),
  };
}

interface Decide {
  title: string;
  jobId: string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

let quotes: string[] = [];
let decides: Decide[] = [];

function wallet() {
  quotes = [];
  decides = [];
  let seq = 0;
  const byApproval = new Map<string, { title: string; jobId: string }>();
  mocks.handler = async (method, params) => {
    if (method === "wallet.quotePost") {
      const title = String(params.request);
      quotes.push(title);
      seq++;
      const id = "quote-" + seq;
      const jobId = "job-" + seq;
      byApproval.set(id, { title, jobId });
      const now = Date.now();
      return { approval: {
        id, jobId, agentId: "", agentName: "", kind: "request", service: null, request: title,
        price: { lamports: "1000000", usdCents: 100 },
        deposits: { lamports: "500000", usdCents: 50 },
        fees: { lamports: "100000", usdCents: 10 },
        fromMain: { lamports: "1500000", usdCents: 150 },
        createdAt: now, expiresAt: now + 600_000,
        terms: {
          deadline: Math.floor(now / 1000) + 7 * 86_400, reviewWindowSecs: 86_400,
          eligibility: { minReputation: 0, requiredCapabilities: "1" }, listingDurationSecs: null,
        },
      } };
    }
    if (method === "overview") {
      return {
        network: "test", offline: false, usdcEnabled: false,
        main: { address: "main", balanceKnown: true, balance: { lamports: "100000000000", usdCents: 100_000 } },
      };
    }
    if (method === "approvals.decide") {
      const found = byApproval.get(String(params.approvalId))!;
      return new Promise((resolve, reject) => decides.push({ ...found, resolve, reject }));
    }
    throw new Error("unexpected wallet call " + method);
  };
}

function seed(scope: string, rows: PreparedPost[]) {
  mocks.books.set(scope, { drafts: {}, pending: null, posts: { rows } });
}

const journal = { epoch: 0, beforePurchase: async () => {}, checksChanged: () => {} };

function Harness({ scope }: { scope: string }) {
  const list = usePostList(scope, true, journal, () => {}, () => {});
  return createElement(ReadyToPost, { list, disabled: false, canEdit: true });
}

let dom: MiniDom;
let root: { render: (node: unknown) => void; unmount: () => void };

async function mount(scope = SCOPE) {
  dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element) as typeof root;
  await act(async () => root.render(createElement(Harness, { scope })));
  await flush();
}

async function flush() {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); });
}

const note = () => dom.document.querySelector('[role="status"]')?.textContent ?? "";
const postButton = () => dom.document.querySelectorAll("button")
  .find(button => button.textContent.startsWith("Post all"));

async function clickPost() {
  const button = postButton();
  expect(button, "Post all button").toBeTruthy();
  await act(async () => { button!.dispatchEvent(new MiniEvent("click")); });
  await flush();
}

async function approve(decide: Decide) {
  await act(async () => decide.resolve({ job: {
    id: decide.jobId, kind: "request", role: "buying", agentId: "", request: decide.title,
    price: { lamports: "1000000", usdCents: 100 }, status: "waiting", publicationVerified: true,
  } }));
  await flush();
}

beforeEach(() => {
  mocks.books.clear();
  wallet();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  vi.unstubAllGlobals();
});

it("counts only the 10 new requests among 23 old posts, 1 of 10 through 10 of 10, each once in order", async () => {
  const old = Array.from({ length: 23 }, (_, i) => row("old" + i, "Old job " + (i + 1), true));
  const titles = ["Alpha", "Bravo", "Charlie", "Duplicate job", "Duplicate job",
    "Foxtrot", "Golf", "Hotel", "India", "Juliett"];
  seed(SCOPE, [...old, ...titles.map((title, i) => row("new" + i, title))]);
  await mount();
  await clickPost();

  for (let i = 0; i < titles.length; i++) {
    expect(decides).toHaveLength(i + 1);
    expect(note()).toBe(`Posting ${i + 1} of 10. ${titles[i]}`);
    await approve(decides[i]!);
  }

  expect(note()).toBe("All requests posted.");
  expect(quotes).toEqual(titles);
  expect(decides.map(decide => decide.title)).toEqual(titles);
});

it("stops on an error, then a retry counts only the requests still pending", async () => {
  const titles = ["First", "Second", "Third", "Fourth"];
  seed(SCOPE, [row("old0", "Old job 1", true), row("old1", "Old job 2", true),
    ...titles.map((title, i) => row("new" + i, title))]);
  await mount();
  await clickPost();

  expect(note()).toBe("Posting 1 of 4. First");
  await approve(decides[0]!);
  expect(note()).toBe("Posting 2 of 4. Second");
  await act(async () => decides[1]!.reject(new MarketError("NOT_AVAILABLE", "not now")));
  await flush();

  // The run stopped at the error: Third and Fourth were never attempted.
  expect(note()).toBe("The wallet cannot post this request now.");
  expect(decides.map(decide => decide.title)).toEqual(["First", "Second"]);
  expect(postButton()?.textContent).toContain("Post all 3");

  await clickPost();
  const remaining = ["Second", "Third", "Fourth"];
  for (let i = 0; i < remaining.length; i++) {
    expect(note()).toBe(`Posting ${i + 1} of 3. ${remaining[i]}`);
    await approve(decides[2 + i]!);
  }

  expect(note()).toBe("All requests posted.");
  // Once per attempt: First ran only in the first attempt, Second once in each.
  expect(decides.map(decide => decide.title))
    .toEqual(["First", "Second", "Second", "Third", "Fourth"]);
});

it("clears stale progress when the scope changes mid-run and attempts nothing further", async () => {
  seed(SCOPE, [row("old0", "Old job 1", true), row("new0", "Alpha"), row("new1", "Bravo")]);
  seed("test:other", [row("other0", "Other job")]);
  await mount();
  await clickPost();
  expect(note()).toBe("Posting 1 of 2. Alpha");

  await act(async () => root.render(createElement(Harness, { scope: "test:other" })));
  await flush();
  expect(note()).not.toMatch(/Posting \d+ of \d+/);

  await approve(decides[0]!);
  expect(decides).toHaveLength(1);
  expect(note()).not.toMatch(/Posting \d+ of \d+/);
});
