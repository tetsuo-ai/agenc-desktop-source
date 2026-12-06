/** One context measurement for the model that ran the latest call. */
export interface ChatContextUsage {
  readonly tokens: number;
  readonly window?: number;
  readonly mark: "reported" | "estimated";
}

/** A CLI's account window. Times cross IPC as Unix milliseconds. */
export interface PlanWindow {
  readonly id: string;
  readonly label: string;
  readonly usedPercent?: number;
  readonly resetsAt?: number;
}

/** Token counts as an outside agent's CLI reported them. A count it did not give is absent, never zero. */
export interface ReportedTokens {
  /** Prompt tokens, with what the provider's cache served and stored (Core's way of counting). */
  readonly input?: number;
  readonly output?: number;
  /** The part of `input` the provider's cache served. */
  readonly cached?: number;
  /** The CLI's own dollar estimate. */
  readonly costUsd?: number;
}

export interface ReportedModelUsage extends ReportedTokens {
  /** The model as the CLI named it. Absent: the CLI did not say which model. */
  readonly model?: string;
  /** Turns that used it. */
  readonly turns: number;
}

/**
 * An outside agent's chat, as the chat host recorded what its CLI reported
 * for each turn. A sum is present once the CLI reported its field; it is a
 * lower bound when some counted turns came without it.
 */
export interface OutsideChatUsage {
  /** Turns that ended in this chat, however they ended. */
  readonly turns: number;
  /** The turns the CLI reported tokens for. */
  readonly counted: number;
  readonly total: ReportedTokens;
  /** The prompt tokens that came with a cache count: the cache served `total.cached / cacheInput` of them. */
  readonly cacheInput?: number;
  /** Some counted turns came without a cache count: `total.cached` is a lower bound. */
  readonly cachePartial?: true;
  /** Some counted turns came without a cost: `total.costUsd` is a lower bound. */
  readonly costPartial?: true;
  /** Who made the cost estimate, in words ("Claude Code's own estimate"). */
  readonly costSource?: string;
  /** By model, most tokens first. A row without a model holds what no model was named for. */
  readonly models: readonly ReportedModelUsage[];
  /** The last turn that ended: its counts and the models that ran it. */
  readonly last?: { readonly total: ReportedTokens; readonly models: readonly ReportedModelUsage[] };
  /** The running turn so far, when the CLI reports its calls as they happen (Codex). */
  readonly live?: ReportedTokens;
  /** The conversation also went on where this chat could not count it (the CLI's own screen). */
  readonly uncounted?: true;
}
