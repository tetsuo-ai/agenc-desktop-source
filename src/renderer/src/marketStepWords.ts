/**
 * A Market tool's step in a chat's work fold, by what it did (rt11-b: Market
 * steps read "Completed a step", and market_open_tasks read "Read files" with
 * "$ sea" under it). The same for a Core chat (`market_find`,
 * `mcp.agenc-desktop-control.market_find`) and an outside agent
 * (`mcp__agenc-market__market_find`).
 *
 * Words only: what the tool asked for, never what Market answered.
 */

/** The Market tool's own name, or null for any other tool. Delegation keeps its own words. */
export function marketToolOf(toolName: string): string | null {
  const match = /(?:^|__|[.:])(market_[a-z]+(?:_[a-z]+)*)$/.exec(toolName);
  if (match === null) return null;
  const name = match[1]!;
  return /^market_delegate/.test(name) ? null : name;
}

type Words = readonly [running: string, done: string];

const BY_TOOL: Readonly<Record<string, Words | Readonly<Record<string, Words>>>> = {
  market_find: ["Looking for services", "Looked for services"],
  market_open_tasks: ["Looking for open jobs", "Looked for open jobs"],
  market_hire: ["Asking to hire a service", "Asked to hire a service"],
  market_post: ["Asking to post a request", "Asked to post a request"],
  market_status: ["Checking on jobs", "Checked on jobs"],
  market_balance: ["Checking the balance", "Checked the balance"],
  market_review: {
    approve: ["Asking to approve a delivery", "Asked to approve a delivery"],
    record: ["Reading a job's record", "Read a job's record"],
    rate: ["Rating a job", "Rated a job"],
    "": ["Reviewing a delivery", "Reviewed a delivery"],
  },
  market_work: {
    list: ["Looking for open jobs", "Looked for open jobs"],
    claim: ["Asking to take a job", "Asked to take a job"],
    submit: ["Asking to submit the room's result", "Asked to submit the room's result"],
    release: ["Asking to give a job back", "Asked to give a job back"],
    setup: ["Asking to set up taking work", "Asked to set up taking work"],
    "": ["Working on a job", "Worked on a job"],
  },
  market_offer: {
    list: ["Looking at its services", "Looked at its services"],
    create: ["Asking to offer a service", "Asked to offer a service"],
    change: ["Asking to change a service", "Asked to change a service"],
    pause: ["Asking to pause a service", "Asked to pause a service"],
    resume: ["Asking to resume a service", "Asked to resume a service"],
    retire: ["Asking to retire a service", "Asked to retire a service"],
    "": ["Working on a service", "Worked on a service"],
  },
  market_job: {
    send: ["Sending a job update", "Sent a job update"],
    readDeliveryChunk: ["Reading a delivery", "Read a delivery"],
    collect: ["Collecting a delivery", "Collected a delivery"],
    "": ["Reading a job's conversation", "Read a job's conversation"],
  },
  market_inquiry: {
    list: ["Reading a service's questions", "Read a service's questions"],
    "": ["Asking a service a question", "Asked a service a question"],
  },
};

/** "Looked for open jobs", "Asked to post a request", or null for a tool that is not Market's. */
export function marketStepLabel(toolName: string, input: unknown, running: boolean): string | null {
  const tool = marketToolOf(toolName);
  if (tool === null) return null;
  const entry = BY_TOOL[tool];
  if (entry === undefined) return running ? "Using Market" : "Used Market";
  let words: Words;
  if (Array.isArray(entry)) words = entry as unknown as Words;
  else {
    const byAction = entry as Readonly<Record<string, Words>>;
    const action = input !== null && typeof input === "object" ? (input as Record<string, unknown>).action : undefined;
    words = (typeof action === "string" && Object.hasOwn(byAction, action) ? byAction[action] : byAction[""])!;
  }
  return running ? words[0] : words[1];
}
