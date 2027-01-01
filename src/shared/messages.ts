export type ConnectionState = "direct" | "hidden" | "connecting" | "ready" | "blocked" | "away" | "offline" | "clock" | "damaged" | "unavailable";
export const privateOffline = "Messages cannot connect privately. Your internet address stays hidden.";
export const signedOutError = "This computer is signed out of Messages.";
export const removedHere = "Messages was removed from this computer.";
export const signInHidden = "Sign-in code stayed hidden.";
/** The shell only opens the isolated inbox and receives a count. Only the inbox uses these types. */
export type Keep = "until-read" | "7" | "30" | "forever";
export type DirectMessages = "everybody" | "contacts" | "nobody";
export type MessageAlerts = { notifications: boolean; names: boolean; sound: boolean; badge: boolean };
export type NoticeTarget = { owner: string; account: string; chat: number };
export type MuteEdit = NoticeTarget & { action: "mute"; muted: boolean };
export type Request =
  | { action: "privacy"; value?: "everybody" | "contacts" }
  | { action: "start" | "resume" | "copy" | "reveal" }
  | { action: "signup"; name: string; history?: Keep }
  | { action: "recover"; name: string; password: string }
  | { action: "delete" | "removeLocal" | "unblock"; account: string }
  | { action: "answer" | "block" | "older"; chat: number; account: string }
  | { action: "label"; chat: number; account: string; label: string }
  | { action: "unlock"; passphrase: string; create: boolean }
  | { action: "enroll"; name: string; password: string; history: Keep }
  | { action: "show"; chat: number | null; notice?: NoticeTarget }
  | { action: "open"; account: string; expected?: string; continueWith?: string }
  | { action: "checkFirstContact"; account: string; text: string }
  | { action: "checkContact"; chat: number; account: string; text: string }
  | { action: "acceptIdentity"; chat: number; account: string }
  | { action: "verify"; chat: number; account: string; number: string }
  | { action: "send"; chat: number; account: string; text: string }
  | { action: "read"; chat: number; through: number }
  | { action: "history"; history: Keep }
  | { action: "lock" };
export type Contact = {
  closedForIdentity?: boolean;
  name?: string;
  request?: boolean;
  other?: boolean;
  chat: number;
  account: string;
  unread: number;
  waiting: number;
};
export function personName(c: Pick<Contact, "name" | "account">) {
  return c.name || c.account.slice(0,7) + "…" + c.account.slice(-4);
}
export type Line = {
  id: number;
  mine: boolean;
  hidden?: number;
  text: string;
  time: string;
  state: "sent" | "queued" | "sending" | "failed" | "unsure" | "received" | "notice";
};
export const marketNotice = (name: string) =>
  `This seller names ${name} as their contact. AgenC cannot check that ${name} agrees.`;

// The window holds this many messages of one conversation: the last page and the older ones the person asked for.
export const mostLines = 400;
export type Thread = Contact & {
  muted?: boolean;
  /** Only on the reply that reopened the chat for a new identity. */
  reopened?: true;
  trimmed?: boolean;
  lines: Line[];
  /** Stands before lines and is only shown. Nothing else may use it. */
  older?: Line[];
  /** Even older messages exist. False once the window holds all it can. */
  earlier?: boolean;
  verified: boolean;
  checked?: boolean;
  /** The name this person gave the contact, only on this computer. */
  label?: string;
  contactName?: string;
  marketName?: string;
  renamed?: string;
  codeMismatch?: boolean;
  cannotCheck?: boolean;
  codeRequired?: boolean;
  safety: string;
  changed: boolean;
  stopped: string;
  checkingDevice: boolean;
  readThrough: number | null;
};
export type Inbox =
  | { state: "locked"; mode?: "new" | "saved" | "manual" | "retry" | "recover"; pendingName?: string; notice?: string; touchID?: boolean }
  | { state: "enroll" }
  | {
      state: "open";
      ownName?: string;
      managed?: boolean;
      signedOut?: true;
      canReveal?: boolean;
      touchID?: boolean;
      discoverable?: boolean;
      directMessages?: DirectMessages | null;
      privacyPending?: true;
      listed?: boolean;
      notice?: string;
      account: string;
      online: boolean;
      history: Keep;
      contacts: Contact[];
      blocked?: { account: string; name?: string }[];
      current: Thread | null;
      restored: boolean;
    };
export type Answer = { ok: true; inbox: Inbox } | { ok: false; error: string; unsent?: true; covered?: true; checkingDevice?: true; reopen?: true; blockedAccount?: string; checkAccount?: string; confirmAccount?: string };
export type MessageSpeech = {
  start(): Promise<"ready" | "model" | "unavailable">;
  transcribe(wav: string): Promise<string | null>;
  cancel(): void;
  onInterrupt(stop: () => void): () => void;
};
export const addressTimeout = 20_000;
export type MessagesLink = { action: "terms" } | { action: "report"; chat: number };
export type ContactTarget = { contact: string | null };
export type MessagesUpdate = NoticeTarget | ContactTarget | "forget-contact" | "address" | "address-ready" | { connection: ConnectionState; online?: boolean } | "lock" | "changed" | "settings" | "blocked" | { name: string; account: string };
export type MessagesApi = {
  whisper?: MessageSpeech;
  connection: (choice: boolean | "retry") => Promise<boolean | "unsaved">;
  // Opening another app never needs an inbox refresh.
  request(data: MessagesLink): Promise<unknown>;
  request(data: Request): Promise<Answer>;
  subscribe: (f: (status: MessagesUpdate, account?: string) => void) => () => void;
  // The conversation whose newest line stands on the page, or none.
  viewing?: (chat: number | null) => void;
};

// Only named Desktop choices may cross from the shell to the private view.
// Do not accept CSS, URLs, selectors or arbitrary attribute values.
export function messagesTheme(value: unknown): string {
  return typeof value === "string" && value.length <= 64 &&
    /^(light|dark)(?::(original|midnight|violet|moss|mocha):(look|classic):(flat|glass)(?::(pill|liquid|underline|block|ibeam)(?::(aurora|tide|ember|prism|signal):(subtle|balanced|expressive))?)?)?$/.test(value)
    ? value : "dark";
}

// The page of each built-in palette, light and dark, as the private page paints it (messages.css, interfaceColors.ts).
const PAGES: Readonly<Record<string, readonly [string, string]>> = {
  original: ["#ffffff", "#141416"], midnight: ["#f9feff", "#0e131a"], violet: ["#fefcff", "#141119"],
  moss: ["#f9fffc", "#0e1411"], mocha: ["#fffcf8", "#17110d"],
};
/** What stands in the pane until the private page has painted: the same background. */
export function messagesBackground(theme: string): string {
  const [mode, id = "original", layout] = theme.split(":");
  if (mode === "dark" && id === "original" && layout === "look") return "#212121";
  return (PAGES[id] ?? PAGES.original!)[mode === "dark" ? 1 : 0];
}
