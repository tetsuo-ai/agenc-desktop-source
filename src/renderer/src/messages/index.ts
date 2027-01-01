import type { ConversationView, DraftEdit, StopConversation } from "../../../main/messages/conversationView.js";
import type { Answer, ConnectionState, Inbox, Keep, Line, MessagesApi, MessagesUpdate, MuteEdit, NoticeTarget, Request, Thread } from "../../../shared/messages.js";
import { addressTimeout, marketNotice, mostLines, personName, privateOffline, removedHere, signInHidden } from "../../../shared/messages.js";
import { dictation, type Phase } from "./dictation.js";
import { followMessagesTheme } from "./theme.js";
import { MARK_BOX, MARK_CORE, MARK_CORNERS } from "../agencMark.js";
import { drawWritingCursor } from "../writingCursor.js";
import { drawWhisperWave, WAVE_HEIGHT, WAVE_WIDTH } from "../whisperWave.js";
import type { WhisperIntensity } from "../whisperMode.js";
import { isWhisperWaveStyle } from "../whisperWaveStyles.js";
import "../components/composer-action.css";
import "./messages.css";

if (document.documentElement) followMessagesTheme(document.documentElement);

declare const __MESSAGES_TEST_COPY__: boolean;
const api = (window as unknown as {
  messages: MessagesApi & {
    request(data: StopConversation): Promise<Answer>;
    request(data: MuteEdit): Promise<boolean>;
    request(data: DraftEdit): Promise<boolean | undefined>;
  };
}).messages;
const root = document.querySelector("main")!;
let inbox: Inbox = { state: "locked" };
let loading: boolean | "refresh" = false;
let revealing = false;
let waitingSend: { input: HTMLTextAreaElement; text: string } | undefined;
// Whether the newest line of the open conversation stands on the page, also while another window is in front.
// Its row and the number beside Messages then show nothing new. It counts as read only in front (schedule).
const never = () => false;
let inView = never;
let recount: (() => void) | undefined;
let viewing: number | null = null;
function tellViewing(chat: number | null) {
  if (chat === viewing) return;
  viewing = chat;
  api.viewing?.(chat);
}
let heldDraft: { owner: string; peer: string; chat: number; safety: string; text: string } | undefined;
const blockedDuringRequest = new Set<string>();
let disposeVoice: (() => void) | undefined;
let disposeLines: (() => void) | undefined;
let refresh = false;
// What a quiet refresh reported. The next one that works takes it away again.
let quietNotice = "";
let epoch = 0;
let draft = "";

const pinned = new Set<string>();
let editor: { input: HTMLTextAreaElement; submit: HTMLButtonElement; repaint(): void } | undefined;
let choosing: false | "contact" | "new" | "settings" = false;
// Pasted under New conversation for a contact that is known already. Contact details takes it over once.
let pastedContact = "";
let settingsRequested = false;
// A connection loss can close the session in the middle of the new contact form.
// Hold only the inputs, never a lookup result or a pending action.
type NewForm = { owner: string; peer: string; history: string; expanded: boolean };
let readForm: (() => NewForm) | undefined;
let interruptedForm: NewForm | undefined;
let destination: NoticeTarget | undefined;
let linkedContact: string | null | undefined;
const linkNote = el("p", "The contact from your link opens after this.", "error");
linkNote.setAttribute("role", "status");
linkNote.setAttribute("data-quiet", "");
let savedForm: NewForm | undefined;
// An incoming click can interrupt an editor before its last draft was sealed.
// Keep edits in this document only, bound to the same contact and safety number.
const heldEdits = new Map<string, string>();
function editKey(owner: string, c: Thread, field: string) {
  return JSON.stringify([owner,c.account,c.chat,c.safety,field]);
}
let keepDetails: (() => void) | undefined;
function forgetEdits() {
  heldEdits.clear();
  savedForm = destination = keepDetails = undefined;
}
// Only main can mark the end of the session as an address change.
let address: { timer?: ReturnType<typeof setTimeout>; since?: number; left: number; ready: boolean } | undefined;
let seller: { name: string; account: string } | undefined;
// The seller whose conversation is being opened. The person shown before must not stay on the page meanwhile.
let openingSeller = "";
let verifying = false;
let updateOpen: ((view: Open, sent?: boolean) => void) | undefined;
const uncertain = new Set<string>();
let deviceTimer: number | undefined;
let checkingChat: number | undefined;
let checks = 0;
let rechecked: number | undefined;

// Only read local readiness, with a bound even when a peer never comes online.
function checkDevice(c: Thread | null) {
  const chat = c?.checkingDevice ? c.chat : undefined;
  if (chat !== checkingChat) {
    window.clearTimeout(deviceTimer);
    deviceTimer = undefined;
    checkingChat = chat;
    checks = 0;
  }
  if (chat === undefined || deviceTimer !== undefined || checks >= 4) return;
  deviceTimer = window.setTimeout(() => {
    deviceTimer = undefined;
    checks++;
    reload();
  }, 1000 * 2 ** checks);
}
const message = document.createElement("p");
message.setAttribute("role", "alert");
message.className = "error";
const status = document.createElement("small");
status.setAttribute("role", "status");
status.className = "status";

// Only main can change this. A Tor update can arrive while a signup is
// pending. Update the words in place, without rebuilding a form or draft.
let connection: ConnectionState = "hidden";
let disconnected = false;
let choosingAddress: HTMLButtonElement | undefined;
const waitingForAddress = () => !!address || (!!choosingAddress && inbox.state === "open");
const unsaved = "Your address stays hidden for now. Could not save this setting. Check it before restarting AgenC.";
function clearPrivateNotice() {
  if (connection === "direct" && (message.textContent === privateOffline || message.textContent === unsaved))
    message.textContent = "";
}
let paintConnection: (() => void) | undefined;
// What the chat server is asked for from the setup page, in the words of a running turn. The form makes room for them.
let settingUp = "";
let quietReconnect: ReturnType<typeof setTimeout> | undefined;
let keepOnline = false;
function endQuietReconnect() {
  keepOnline = false;
  clearTimeout(quietReconnect);
  quietReconnect = undefined;
}
let paintSwitch: (() => void) | undefined;
const connectionWords: Record<ConnectionState,string> = {
  direct: "", hidden: "", ready: "",
  connecting: "Connecting privately…",
  blocked: "This network may block the private connection. Your internet address stays hidden.",
  away: "The chat server does not answer. Messages keeps trying. Your address stays hidden.",
  offline: "This computer is offline. Messages connects again by itself.",
  clock: "Check your computer’s clock and time zone. Messages cannot connect privately.",
  damaged: "Tor is missing or damaged. Reinstall AgenC to connect privately.",
  unavailable: "Messages cannot connect privately. This version has no private address for the chat server.",
};

function connectionNotice(withSwitch: boolean, form = withSwitch) {
  const box = el("div","","connection-note");
  const moving = el("div","","connecting");
  const phrase = el("span");
  moving.setAttribute("role","status");
  moving.append(drawMark(),phrase);
  const line = el("small");
  line.setAttribute("role","status");
  const retry = el("button","Try again");
  const settings = el("button","Connection settings");
  retry.type = settings.type = "button";
  retry.onclick = () => { if (!waitingForAddress()) void api.connection("retry").catch(()=>{}); };
  settings.onclick = () => {
    // New conversation already has the switch. Keep the form and its selection.
    if (!unfolded?.isConnected) return showAccountSettings();
    if (unfolded.hidden) root.querySelector<HTMLButtonElement>('[aria-controls="account-settings"]')?.click();
    unfolded.scrollIntoView?.({ block:"nearest" });
  };
  box.append(moving,line,retry,settings);
  paintConnection = () => {
    const setup = inbox.state === "locked" || inbox.state === "enroll";
    const starting = connection === "connecting" || (!!settingUp && connection === "hidden");
    const going = setup && (starting || (!!settingUp && (connection === "ready" || connection === "direct")));
    const words = inbox.state === "open" && inbox.signedOut ? "" : going ? "This can take a few seconds."
      : quietReconnect ? "" : connectionWords[connection];
    const problem = !!words && !starting && !going && connection !== "offline";
    // An open form waits with the same moving mark. Beside the text field of a chat the line stays still.
    const waiting = form && !setup && !!words && connection === "connecting";
    box.hidden = !setup && !words;
    moving.hidden = !going && !waiting;
    phrase.textContent = moving.hidden ? "" : starting ? "connecting privately" : settingUp;
    line.textContent = waiting ? "" : words;
    retry.hidden = !problem || connection === "unavailable";
    settings.hidden = !problem || withSwitch;
    // A problem brings the form back, with what can be done about it.
    root.setAttribute("data-setting-up",String(going && !!settingUp));
  };
  paintConnection();
  return box;
}

function addressSwitch(compact = false) {
  const section = el("section","","address-choice");
  const toggle = el("button","Hide my internet address");
  toggle.type = "button";
  toggle.setAttribute("role","switch");
  toggle.setAttribute("aria-describedby","address-help");
  const help = el("p");
  help.id = "address-help";
  toggle.onclick = async () => {
    if (waitingForAddress() || !toggle.isConnected) return;
    choosingAddress = toggle;
    toggle.disabled = true;
    try {
      if (await api.connection(connection === "direct") === "unsaved" && toggle.isConnected && connection !== "direct")
        message.textContent = unsaved;
    }
    catch { if (toggle.isConnected) message.textContent = "Could not change the connection. Check your settings."; }
    finally {
      if (choosingAddress === toggle) {
        choosingAddress = undefined;
        if (refresh && !loading) {
          refresh = false;
          reload();
        }
      }
      toggle.disabled = !!address;
      followContact();
    }
  };
  paintSwitch = () => {
    toggle.disabled = !!address || !!choosingAddress;
    const hidden = connection !== "direct";
    toggle.setAttribute("aria-checked",String(hidden));
    help.textContent = hidden ? "Messages uses Tor to hide your internet address from the chat server." :
      "The chat server can see your internet address.";
  };
  paintSwitch();
  section.append(toggle,help);
  if (!compact) section.append(
    el("p","The server still sees which accounts write to each other, when and how much. The person you write to knows who you are."),
    el("p","Someone who watches both connections may be able to match them by timing. This setting covers Messages only."));
  return section;
}

// What became of a choice of who can write. It stands beside the setting, which shows the server's answer.
const wait = "Please wait…";
const unspoken = new Set<Request["action"]>(["copy", "privacy", "send", "block", "checkContact", "checkFirstContact", "acceptIdentity"]);
const accountDeleted = "Account deleted.";
// What a person pressed last. Messages can close before the answer comes.
let pressed: Request["action"] | undefined;
const changing = new Set<Request["action"]>(["answer", "block", "unblock", "label", "open", "checkFirstContact", "checkContact", "acceptIdentity", "verify", "history"]);
const unchanged = "Not changed. Try again.";
let privacyNote = "";
let paintPrivacy: (() => void) | undefined;
let wished: "everybody" | "contacts" | undefined;
function notePrivacy(text: string) {
  privacyNote = text;
  paintPrivacy?.();
}
async function choosePrivacy(value: "everybody" | "contacts") {
  const generation = epoch;
  const reply = await act({ action: "privacy", value });
  if (generation !== epoch) return;
  const now = inbox.state === "open" ? inbox.directMessages : undefined;
  const failed = !reply?.ok || (now !== wished && now !== null && !(inbox.state === "open" && inbox.privacyPending));
  if (failed) message.textContent = "";
  notePrivacy(failed ? unchanged : "");
}

// A refresh can outrun a click: the one that brings the window forward, or any in a busy chat.
// The click waits for it, and acts only on an unchanged conversation that still shows its control.
let afterRefresh: (() => void) | undefined;
// On a settings page a press that waits says so, and one that was dropped does too.
const inSettings = () => privacyNote !== wait &&
  (choosing === "settings" || choosing === "new" || (inbox.state === "open" && !inbox.current));
function later(press: () => void) {
  afterRefresh = press;
  if (inSettings()) status.textContent = wait;
}
const dropped = () => { if (inSettings()) message.textContent = "Not done. Try again."; };
const waits = (control: HTMLElement) => loading === "refresh" && control.isConnected && document.hasFocus();
const ready = (control: HTMLElement) => control.isConnected && document.hasFocus() && !loading;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, value = "", css = "") {
  const x = document.createElement(tag);
  x.textContent = value;
  x.className = css;
  return x;
}
function button(title: string, fn: () => void, css = "", defer?: Person) {
  const x = el("button", title, css);
  x.type = "button";
  x.onclick = () => {
    // Locking and going back ask nobody and change nothing, so a refresh does not hold them up.
    if (fn === lock || (fn === back && (loading === "refresh" || waitingForAddress()))) {
      if (x.isConnected) fn();
      return;
    }
    if (waitingForAddress()) return;
    if (waits(x)) {
      // Rows may be rebuilt. Resolve the same account and chat in the new list.
      if (!defer) later(() => { if (x.isConnected && !x.disabled) fn(); });
      else afterRefresh = () => {
        if (inbox.state !== "open") return;
        const same = inbox.contacts.find(p => p.account === defer.account && p.chat === defer.chat && p.name === defer.name);
        if (same) choose(same);
      };
      return;
    }
    if (ready(x)) fn();
  };
  return x;
}
function field(name: string, type = "text", required = true) {
  const x = el("input");
  x.type = type;
  x.name = name;
  x.required = required;
  x.setAttribute("aria-label", name);
  x.placeholder = name;
  x.autocomplete = "off";
  x.spellcheck = false;
  x.autocapitalize = "none";
  if (type === "password") {
    x.minLength = 12;
    x.maxLength = 512;
  }
  return x;
}
// A one-line input would silently join two halves of a damaged paste.
function contactField(label: string) {
  const input = field(label);
  input.onpaste = event => {
    const value = event.clipboardData?.getData("text/plain") ?? "";
    if (!/[\r\n]/.test(value)) return;
    const pasted = input.value.slice(0, input.selectionStart ?? 0) + value +
      input.value.slice(input.selectionEnd ?? input.value.length);
    if (pasted.split(/[\r\n]/).filter(line => /[^ ]/.test(line)).length < 2) return;
    event.preventDefault();
    input.form?.append(message);
    message.textContent = "Paste the complete contact text without changing it.";
  };
  return input;
}
const historyNames: Record<Keep, string> = {
  "until-read": "Delete when marked read",
  "7": "Keep for 7 days",
  "30": "Keep for 30 days",
  forever: "Keep on this device",
};
function policy(current: Keep) {
  const select = el("select", "", "history-choice");
  select.setAttribute("aria-label", "Local message history");
  for (const key of ["until-read", "7", "30", "forever"] as const) select.add(new Option(historyNames[key], key));
  select.value = current;
  return select;
}
function form(title: string, submitLabel: string, go: () => void, ...fields: HTMLElement[]) {
  const f = el("form");
  const submit = el("button", submitLabel, "accent");
  submit.type = "submit";
  if (title) f.append(el("h2", title), ...fields, submit);
  else {
    const action = el("div", "", "setup-submit");
    action.append(submit, status);
    f.append(...fields, action);
  }
  f.onsubmit = (e) => {
    e.preventDefault();
    if (waitingForAddress()) return;
    // A page can hold several forms. The answer stands in the one it is about.
    if (title) f.append(message);
    if (waits(f)) later(() => { if (f.isConnected) go(); });
    else if (ready(f)) go();
  };
  return f;
}
function reset(next: Extract<Inbox, {state:"locked"}> = {state:"locked",mode:"saved"}, history?: Keep, name?: string) {
  ++epoch;
  if (revealing) next = { ...next, notice:signInHidden };
  revealing = false;
  endQuietReconnect();
  afterRefresh = undefined;
  loading = refresh = false;
  settingUp = "";
  settingsRequested = false;
  clearTimeout(address?.timer);
  address = undefined;
  choosingAddress = undefined;
  pastedContact = "";
  unfolded = paintPrivacy = undefined;
  readForm = interruptedForm = undefined;
  forgetEdits();
  privacyNote = "";
  seller = undefined;
  openingSeller = "";
  waitingSend = heldDraft = undefined;
  disposeVoice?.();
  disposeVoice = undefined;
  disposeLines?.();
  disposeLines = undefined;
  root.removeAttribute("aria-busy");
  checkDevice(null);
  draft = "";
  archived.clear();
  otherExpanded = expanded = collapsed = false;
  root.removeAttribute("data-slide");
  root.removeAttribute("data-collapsed");
  root.removeAttribute("data-list");
  root.removeAttribute("data-thread");
  choosing = verifying = false;
  uncertain.clear();
  pinned.clear();
  updateOpen = undefined;
  editor = undefined;
  status.textContent = "";
  message.removeAttribute("data-quiet");
  // The initial Lock, its event and the answer can describe the same
  // screen. Keep the person's button and focus, including on a save error.
  if (inbox.state === "locked" && inbox.mode === "saved" && next.mode === "saved" &&
      !!inbox.touchID === !!next.touchID) {
    inbox = next;
    if (message.textContent !== (next.notice ?? "")) message.textContent = next.notice ?? "";
    return;
  }
  root.replaceChildren();
  inbox = next;
  root.className = "locked";
  welcome(next, undefined, history, next.mode === "recover" ? "" : name, name);
}
function lock() {
  forgetContact();
  reset({ state:"locked", mode:"saved", touchID:inbox.state === "open" && inbox.touchID });
  const started = epoch;
  // The Mac may have gained Touch ID since opening Messages.
  void api.request({ action: "lock" }).then(reply => {
    if (epoch > started + 1 || loading || inbox.state !== "locked" || inbox.mode !== "saved" ||
        !reply.ok || reply.inbox.state !== "locked" || reply.inbox.mode !== "saved") return;
    if (!!reply.inbox.touchID === !!inbox.touchID && !reply.inbox.notice) return;
    reset({ ...reply.inbox, notice: reply.inbox.notice || inbox.notice });
  }).catch(() => window.close());
}

function reload() {
  if (address && !address.ready) return;
  if (loading || choosingAddress) {
    refresh = true;
    return;
  }
  if (inbox.state === "open") void act({ action: "show", chat: inbox.current?.chat ?? null }, true);
}
async function act(request: Request, background = false) {
  if (loading || (waitingForAddress() && !(address?.ready && background && request.action === "show"))) return;
  const returning = !!address;
  blockedDuringRequest.clear();
  loading = background ? "refresh" : true;
  revealing = request.action === "reveal";
  let canSend = false;
  let reread = false;
  let ask = false;
  // A quiet refresh changes nothing a person waits for. Its buttons must not flicker.
  if (!background) root.setAttribute("aria-busy", "true");
  // A send says nothing here. The mark of its line tells how it went. A question of the system needs no words beside it.
  status.textContent = background || unspoken.has(request.action) ? "" : wait;
  if (!background) {
    pressed = request.action;
    message.textContent = "";
    message.removeAttribute("data-quiet");
  }
  settingUp = request.action === "signup" ? "creating your account" : request.action === "recover" ? "restoring your account"
    : request.action === "resume" && inbox.state === "locked" && inbox.pendingName ? "finishing setup" : "";
  if (settingUp) paintConnection?.();
  const generation = epoch, duringExchange = keepOnline;
  try {
    const reply = await api.request(request);
    if (generation !== epoch) {
      // Successful removal locks the old session before its IPC reply arrives.
      // Accept only the empty setup screen after that one lock. Never restore
      // account data or interrupt an unlock that has already started.
      if ((request.action === "delete" || request.action === "removeLocal") && generation + 1 === epoch && !loading &&
          inbox.state === "locked" && inbox.mode === "saved" && reply.ok &&
          reply.inbox.state === "locked" && reply.inbox.mode === "new") {
        reset({state:"locked",mode:"new",notice:request.action === "removeLocal" ? removedHere : accountDeleted});
      }
      return;
    }
    if (returning) {
      if (!reply.ok && reply.covered) return;
      if (!reply.ok || reply.inbox.state !== "open" || reply.inbox.signedOut ||
          inbox.state !== "open" || reply.inbox.account !== inbox.account) return reset();
      clearTimeout(address?.timer);
      address = undefined;
      paintSwitch?.();
    }
    if (!reply.ok) {
      // Another window covers this one. It refreshes again as soon as it shows.
      if (background && reply.covered) return;
      // A newer line or a focus change can invalidate the boundary during dwell.
      // Only a fresh view can establish another one. Manual reads still report errors.
      if (background && request.action === "read") {
        reread = document.hasFocus() && document.visibilityState === "visible";
        if (reread) refresh = true;
        return;
      }
      if (reply.reopen && (request.action === "enroll" || request.action === "unlock")) {
        reset();
        message.textContent = reply.error;
        return;
      }
      if (request.action === "start") return reset({state:"locked",mode:"saved",notice:reply.error});
      if (request.action === "open" && (reply.blockedAccount || reply.confirmAccount)) return reply;
      if (request.action === "checkContact" || request.action === "acceptIdentity") refresh = true;
      if (!background || !message.textContent) {
        message.textContent = reply.error;
        quietNotice = background ? reply.error : "";
      }
      if (request.action === "open" && reply.checkAccount) return reply;
      if (request.action === "send") {
        refresh = true;
        if (reply.unsent) {
          if (editor) {
            editor.input.readOnly = false;
            editor.submit.disabled = false;
            editor.repaint();
            // A new conversation can start its check after the line was entered. Nothing left
            // yet, so the line goes out once after the check, like an Enter during the check.
            if (reply.checkingDevice && rechecked !== request.chat && editor.input.value === request.text) {
              rechecked = checkingChat = request.chat;
              window.clearTimeout(deviceTimer);
              deviceTimer = undefined;
              checks = 0;
              waitingSend = { input: editor.input, text: request.text };
              message.textContent = "";
              return;
            }
          }
          message.textContent = reply.checkAccount ? reply.error : "Not sent. Your draft is still here. " + reply.error;
          return;
        }
        uncertain.add(request.account);
        draft = "";
        // Show the guard immediately, even if the follow-up read fails.
        render();
      }
      return;
    }
    if (reply.inbox.state === "open" && blockedDuringRequest.size) {
      // Ignore stale rows, but keep a send receipt for an unrelated chat.
      const view: Open = reply.inbox;
      if (view.current && blockedDuringRequest.has(view.current.account)) {
        refresh = true;
        return;
      }
      view.contacts = view.contacts.filter(c => !blockedDuringRequest.has(c.account));
      view.conversations = view.conversations?.filter(c => !blockedDuringRequest.has(c.account));
    }
    if (quietNotice && message.textContent === quietNotice) message.textContent = "";
    quietNotice = "";
    const previous = inbox;
    if (reply.inbox.state === "locked") {
      // The page asked by itself and Messages is still locked. Text that was never sent waits on, as over any lock.
      const stays = background && (reply.inbox.mode === "saved" || reply.inbox.mode === "manual");
      const unsent = stays ? heldDraft : undefined;
      const form = stays ? interruptedForm : undefined;
      if (background && reply.inbox.mode === "saved" && !reply.inbox.notice && message.textContent === signInHidden) {
        reset({ ...reply.inbox, notice:signInHidden });
        heldDraft = unsent;
        interruptedForm = form;
        return;
      }
      // An interrupted signup or refused name keeps the chosen retention,
      // but never carry it across a lock, an unlock or a restored account.
      const retry = request.action === "signup" && (reply.inbox.mode === "new" || reply.inbox.mode === "retry");
      // The typed name stays in its field, so a refused name or a wrong code needs only its own correction.
      const name = reply.inbox.mode === "saved" || reply.inbox.mode === "manual" ? undefined
        : request.action === "signup" || request.action === "recover" ? request.name
        : request.action === "resume" && previous.state === "locked" ? previous.pendingName : undefined;
      reset(reply.inbox, retry ? request.history : undefined, name);
      heldDraft = unsent;
      interruptedForm = form;
      return;
    }
    // Unblocking is not a request to select the restored conversation.
    inbox = request.action === "unblock" && reply.inbox.state === "open" && reply.inbox.current?.account === request.account
      ? { ...reply.inbox, current: null }
      : reply.inbox;
    // A view can finish after the disconnect, or after ARC came back.
    if (inbox.state === "open" && (disconnected || (duringExchange && connection === "ready")))
      inbox = { ...inbox, online:keepOnline || !disconnected };
    if (inbox.state === "open" && (inbox.signedOut || (previous.state === "open" && previous.account !== inbox.account))) {
      forgetEdits();
      forgetContact();
    }
    if (inbox.state === "open" && inbox.signedOut) {
      endQuietReconnect();
      waitingSend = rechecked = undefined;
    }
    const sealed = inbox.state === "open" ? (inbox as Open).draft : undefined;
    if (inbox.state === "open" && inbox.signedOut && sealed === "") {
      heldDraft = undefined;
      draft = "";
      if (editor) editor.input.value = "";
    } else if (previous.state !== "open" && sealed !== undefined) draft = sealed;
    checkDevice(inbox.state === "open" && !inbox.signedOut ? inbox.current : null);
    if (previous.state === "open" && inbox.state === "open") {
      // Without a connection the server could not say who can write.
      const keepForm = background && previous.account === inbox.account && !inbox.signedOut &&
        (settingsShown() || !!unfolded?.isConnected);
      ask = (returning && settingsShown()) || (!inbox.signedOut && settingsShown() && !previous.online && inbox.online && inbox.directMessages == null);
      const before = previous.current;
      const after = inbox.current;
      const sameKey = previous.account === inbox.account && before?.chat === after?.chat &&
        before?.account === after?.account && before?.safety === after?.safety;
      const sameIdentity = sameKey && before?.changed === after?.changed && before?.verified === after?.verified &&
        before?.closedForIdentity === after?.closedForIdentity &&
        before?.request === after?.request && before?.name === after?.name;
      if (request.action === "show" && request.notice && !inbox.signedOut && previous.account === inbox.account) {
        savedForm = readForm?.() ?? savedForm;
        keepDetails?.();
        if (before && !sameKey && draft && !before.request && !before.changed && !before.codeMismatch && !before.closedForIdentity)
          heldEdits.set(editKey(previous.account,before,"draft"),draft);
      }
      if (!sameIdentity) {
        // Never take an interrupted send to another safety number.
        const keep = waitingSend?.text ?? (previous.signedOut && draft);
        if (keep && before) {
          heldDraft = { owner: previous.account, peer: before.account, chat: before.chat, safety: before.safety, text: keep };
        }
        // The other person can write first. The words typed here come back with the text field after Answer.
        if (!sameKey || after?.changed || after?.closedForIdentity) draft = sealed ?? "";
        else if (before?.request && !after?.request && !draft && sealed) draft = sealed;
        if (!keepForm) choosing = verifying = false;
        if (background) message.textContent = "";
      }
      if (request.action === "block" || (request.action === "privacy" && (!background || message.textContent !== signInHidden)))
        message.textContent = inbox.notice ?? "";
      // The block worked. This is news and no error.
      if (request.action === "block") message.setAttribute("data-quiet", "");
      if (request.action === "send") { draft = ""; rechecked = undefined; }
      // Keep native input, selection, focus and composition intact while the
      // controls still belong to exactly the same conversation and identity.
      const sameCheck = before?.marketName === after?.marketName && before?.contactName === after?.contactName &&
        before?.renamed === after?.renamed && before?.checked === after?.checked && before?.codeMismatch === after?.codeMismatch &&
        before?.cannotCheck === after?.cannotCheck && before?.codeRequired === after?.codeRequired;
      // A chat can change its notice and pause its editor in place. The forms have different controls.
      const accessChanged = previous.signedOut !== inbox.signedOut;
      if ((keepForm || (sameIdentity && sameCheck)) && updateOpen && (!accessChanged || (after && !choosing && !after.request)) &&
          (background || request.action === "send" || request.action === "read" ||
            request.action === "copy" || request.action === "privacy" || request.action === "unblock")) {
        if (request.action === "send" && editor) {
          editor.input.value = "";
          editor.input.readOnly = false;
        }
        updateOpen(inbox, request.action === "send");
        canSend = background && !accessChanged && previous.online === inbox.online;
        return reply;
      }
    }
    const selected = inbox.state === "open" ? inbox.current : null;
    if (heldDraft && selected && inbox.state === "open" && heldDraft.owner === inbox.account &&
        heldDraft.peer === selected.account && heldDraft.chat === selected.chat && heldDraft.safety === selected.safety &&
        !selected.changed && !selected.closedForIdentity && !selected.request && !selected.codeMismatch) {
      draft = heldDraft.text;
      heldDraft = undefined;
    }
    if (inbox.state === "open" && selected && !selected.request && !selected.changed && !selected.codeMismatch && !selected.closedForIdentity) {
      const key = editKey(inbox.account,selected,"draft");
      draft = heldEdits.get(key) ?? draft;
      heldEdits.delete(key);
    }
    const old = previous.state === "open" ? previous.current : null;
    if (!background) {
      // ARC reuses the number even when the previous editor belonged to a different key.
      if (request.action === "checkContact" && inbox.state === "open" &&
          (selected?.reopened || selected?.chat !== request.chat || old?.changed || old?.closedForIdentity)) {
        draft = "";
        heldDraft = waitingSend = undefined;
        choosing = false;
      } else if (request.action === "checkContact" || request.action === "acceptIdentity") choosing = "contact";
      else if (choosing !== "settings" || (request.action !== "history" && request.action !== "reveal")) choosing = false;
      verifying = false;
    }
    // The first safety number of a new conversation arrives after its page.
    // Whoever waits there goes on in the message field.
    const now = selected;
    const waited = !!old && !old.safety && old.account === now?.account && old.chat === now.chat &&
      document.activeElement === root.querySelector(".lines");
    const typing = background && editor && document.activeElement === editor.input && old && now &&
      old.chat === now.chat && old.account === now.account && old.safety === now.safety && !now.changed && !now.codeMismatch;
    const selection = typing && editor ? [editor.input.selectionStart, editor.input.selectionEnd] as const : undefined;
    const form = interruptedForm;
    interruptedForm = undefined;
    const restore = form && inbox.state === "open" && !inbox.signedOut && inbox.account === form.owner &&
      !settingsRequested ? form : undefined;
    if (restore) {
      choosing = "new";
      ask = restore.expanded;
    }
    render(!background || waited || !!typing, restore);
    if (selection) editor?.input.setSelectionRange?.(...selection);
    return reply;
  } catch {
    if (generation === epoch) {
      lock();
      message.textContent = "The secure session ended. Check your conversation after unlocking.";
    }
  } finally {
    clearPrivateNotice();
    if (generation === epoch) {
      loading = false;
      revealing = false;
      if (settingUp) {
        settingUp = "";
        paintConnection?.();
      }
      status.textContent = "";
      root.removeAttribute("aria-busy");
      if (waitingSend && !reread && checkingChat === undefined) {
        const { input, text } = waitingSend;
        waitingSend = undefined;
        // The same editor survives only an unchanged conversation and safety number.
        // Consume once before submitting. Never retry a send or change Send to Queue.
        if (canSend && editor?.input === input && input.isConnected && !input.disabled &&
            !input.readOnly && input.value === text && document.hasFocus() && document.visibilityState === "visible") {
          editor.submit.click();
        } else {
          message.textContent = editor?.input !== input
            ? "Not sent. The conversation changed. Your draft stays with the original contact."
            : "Not sent. Check your connection and review your draft before trying again.";
        }
      }
      const resume = afterRefresh;
      afterRefresh = undefined;
      followContact();
      if (destination && !loading) followNotice();
      else if (seller && !loading) void openSeller();
      else if (settingsRequested && !loading) showAccountSettings();
      else if (resume && canSend && !loading && !waitingSend && document.hasFocus() &&
          document.visibilityState === "visible") resume();
      else if (resume) dropped();
      if (!loading && privacyNote === wait) notePrivacy(unchanged);
      if (ask && !loading) void act({action:"privacy"},true);
      if (refresh && !loading) {
        refresh = false;
        queueMicrotask(reload);
      }
    }
  }
}

function setupField(input: HTMLInputElement | HTMLSelectElement, title: string, placeholder?: string) {
  const label = el("label", "", "setup-field");
  if (placeholder !== undefined && "placeholder" in input) input.placeholder = placeholder;
  label.append(el("span", title), input);
  return label;
}

function encryptionNotice() {
  return el("p", "Messages are encrypted from your computer to theirs. The encryption is new and nobody outside has reviewed it yet.", "encryption-notice");
}

function setupScreen(title: string, description: string, controls: HTMLElement, secondary?: HTMLButtonElement, compact = false, pane?: HTMLElement) {
  const layout = el("section", "", "setup-screen");
  const intro = el("div", "", "setup-intro");
  const heading = el("h1", title);
  heading.id = "setup-title";
  intro.append(heading);
  const detail = el("div", "", "setup-details");
  detail.append(el("p", description));
  if (compact) {
    detail.id = "setup-details";
    detail.append(el("p", "Compare safety numbers with your contact before sharing sensitive details."));
    detail.hidden = true;
    const help = button("i", () => {
      detail.hidden = !detail.hidden;
      help.setAttribute("aria-expanded", String(!detail.hidden));
    }, "setup-help");
    help.setAttribute("aria-label", pane ? "About finding a contact" : "About usernames and account recovery");
    help.setAttribute("aria-controls", detail.id);
    help.setAttribute("aria-expanded", "false");
    help.onkeydown = (event) => {
      if (event.key === "Escape" && !detail.hidden) {
        detail.hidden = true;
        help.setAttribute("aria-expanded", "false");
      }
    };
    intro.append(help);
  }
  intro.append(detail);
  controls.className = "setup-controls";
  controls.setAttribute("aria-labelledby", heading.id);
  if (secondary) {
    secondary.className = "setup-secondary";
    controls.querySelector(".setup-submit")!.append(secondary);
  }
  controls.append(message);
  layout.append(intro, controls);
  if (pane) {
    pane.append(layout);
    return layout;
  }
  if (typeof __MESSAGES_TEST_COPY__ === "undefined" || __MESSAGES_TEST_COPY__) {
    layout.append(el("p", "Private pilot. Use test accounts only. Independent review is pending.", "setup-pilot"));
  }
  layout.append(addressSwitch(true),connectionNotice(true));
  root.replaceChildren(layout);
  showLinkNote();
  return layout;
}

const restoring = "This signs out your other computer and gives you a new contact text to send to your contacts. Your old messages stay on the old computer.";
function welcome(state: Extract<Inbox,{state:"locked"}>, recover = state.mode === "recover",
    initialHistory: Keep = "forever", draftName = "", restoreName = "") {
  message.textContent = state.notice ?? "";
  if (state.notice === accountDeleted || state.notice === removedHere) message.setAttribute("data-quiet", "");
  if (state.mode === "manual") {
    const secret = field("Local passphrase", "password");
    const enter = form("", "Unlock", () => {
      const passphrase = secret.value;
      secret.value = "";
      void act({action:"unlock",create:false,passphrase});
    }, setupField(secret,"Local passphrase","Enter your existing passphrase"));
    setupScreen("Unlock Messages", "This profile was created with a passphrase. Unlock it once to save it in your computer’s secure storage.",enter);
    if (document.hasFocus()) secret.focus();
    return;
  }
  if (state.mode === "saved") {
    const enter = form("", "Unlock Messages", () => void act({action:"resume"}));
    setupScreen("Messages is locked", state.touchID
      ? "Unlock with Touch ID or your Mac’s password to reconnect and receive message notifications."
      : "Unlock on this computer to reconnect and receive message notifications.", enter);
    if (document.hasFocus()) enter.querySelector("button")?.focus();
    return;
  }
  const login = field("Username");
  login.maxLength = recover ? 64 : 32;
  login.minLength = 3;
  login.value = state.pendingName ?? (recover ? restoreName : draftName);
  login.readOnly = !!state.pendingName;
  if (recover && state.pendingName) {
    // The code was entered here already. The other computer may have none to show any more.
    const finish = form("", "Finish setup", () => void act({action:"resume"}), setupField(login, "Username"));
    setupScreen("Restore Messages", restoring, finish);
    if (document.hasFocus()) finish.querySelector("button")?.focus();
    return;
  }
  if (recover) {
    const code = field("Sign-in code", "password");
    const restore = form("", "Replace old identity and restore", () => {
      const password = code.value;
      code.value = "";
      void act({action:"recover", name:login.value.trim(), password});
    }, setupField(login, "Username", "Your username"), setupField(code, "Sign-in code", "From your other computer"));
    const back = button("Back", () => welcome({ ...state, notice:undefined }, false, initialHistory, draftName));
    setupScreen("Restore Messages", restoring, restore, back);
    if (document.hasFocus()) login.focus();
    return;
  }
  const keep = policy(initialHistory);
  const signup = form("", state.pendingName ? "Finish setup" : "Create account", () => {
    const name = login.value.trim();
    if (name.length < login.minLength) return;
    keep.disabled = login.disabled = true;
    void act({action:"signup", name, history:keep.value as Keep}).finally(() => {
      keep.disabled = login.disabled = false;
      if (login.isConnected && document.hasFocus()) login.focus();
    });
  }, setupField(login, "Username", "Choose a name"), encryptionNotice(), setupField(keep, "Local message history"));
  if (!state.pendingName) {
    const terms = el("a", "Terms");
    terms.setAttribute("href", "https://agenc.ag/terms");
    terms.onclick = event => {
      event.preventDefault();
      void api.request({ action:"terms" }).catch(() => {
        if (terms.isConnected) message.textContent = "Read the Terms at https://agenc.ag/terms.";
      });
    };
    const note = el("p", "", "setup-terms");
    note.append(el("span", "By creating an account you agree to the "), terms, el("span", " and confirm that you are 18 or older."));
    signup.insertBefore(note, signup.querySelector(".setup-submit"));
  }
  const submit = signup.querySelector("button")!;
  const validate = () => { submit.disabled = login.value.trim().length < login.minLength; };
  login.oninput = validate;
  validate();
  // An answer belongs to the page it was given on.
  const other = button("Use existing account", () => welcome({ ...state, notice:undefined }, true, keep.value as Keep, login.value));
  setupScreen("Set up Messages",
    "Choose a name so people can find you. Your account and your messages stay on this computer. Nobody can reset it for you.",
    signup, state.pendingName ? undefined : other, true);
  if (document.hasFocus()) (state.pendingName ? submit : login).focus();
}

type Open = Extract<Inbox, { state: "open" }> & ConversationView;
const paths = {
  // Same 16 px grid, strokes and silhouettes as Desktop's HeaderIcons.
  search:"M12.25 7.25a5 5 0 1 1-10 0 5 5 0 1 1 10 0M10.75 10.75l3.25 3.25",
  panel:"M4 2.75h8a2.25 2.25 0 0 1 2.25 2.25v6A2.25 2.25 0 0 1 12 13.25H4A2.25 2.25 0 0 1 1.75 11V5A2.25 2.25 0 0 1 4 2.75ZM9.75 2.75v10.5",
  more:"M8 3.5h.01M8 8h.01M8 12.5h.01",
  plus:"M8 2.25v11.5M2.25 8h11.5",
  close:"m3.75 3.75 8.5 8.5M12.25 3.75l-8.5 8.5",
  muted:"M2 2l12 12M4.1 5.9A5 5 0 0 0 3.75 7v1.75c0 1.1-.5 1.85-1.5 2.5H11M6 3.25A4.25 4.25 0 0 1 12.25 7v1.75M6.5 13.75h3",
  bell:"M3.75 7a4.25 4.25 0 0 1 8.5 0v1.75c0 1.1.5 1.85 1.5 2.5H2.25c1-.65 1.5-1.4 1.5-2.5V7ZM6.5 13.75h3",
  whisper:"M2.25 6.75v2.5M5.25 4.75v6.5M8.25 2.75v10.5M11.25 4.75v6.5M14.25 6.75v2.5",
  down:"M8 3.4v9M4.2 8.6 8 12.4l3.8-3.8",
  copy:"M6.8 4.8h4.8a1.6 1.6 0 0 1 1.6 1.6v4.8a1.6 1.6 0 0 1-1.6 1.6H6.8a1.6 1.6 0 0 1-1.6-1.6V6.4a1.6 1.6 0 0 1 1.6-1.6ZM10.8 4.8V4c0-1-.8-1.8-1.8-1.8H4c-1 0-1.8.8-1.8 1.8v5c0 1 .8 1.8 1.8 1.8h1.2",
  lock:"M4.75 6.75V5a3.25 3.25 0 0 1 6.5 0v1.75M4.25 6.75h7.5q1.5 0 1.5 1.5v4.5q0 1.5-1.5 1.5h-7.5q-1.5 0-1.5-1.5v-4.5q0-1.5 1.5-1.5ZM8 9.75v1.5",
  // The marks of a line: it left, it waits, or it needs a look.
  sent:"M3.4 8.6 6.5 11.7 12.7 4.7",
  waiting:"M13.4 8A5.4 5.4 0 1 1 2.6 8a5.4 5.4 0 0 1 10.8 0M8 5.1V8l1.9 1.3",
  alert:"M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM8 4.8v3.6M8 11h.01",
};
function tool(title: string, icon: keyof typeof paths, fn: () => void, css = "") {
  return withIcon(button("", fn, "tool " + css), title, icon);
}
/** Icons are drawn here, because this page loads no pictures, also none from its styles. */
function drawIcon(icon: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox","0 0 16 16");
  svg.setAttribute("aria-hidden","true");
  const path = document.createElementNS(ns,"path");
  path.setAttribute("d",paths[icon]);
  svg.append(path);
  return svg;
}
/** The AgenC mark of a running turn (AgencTraceMark.tsx): its outline draws itself, here from the styles. */
function drawMark() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox",MARK_BOX);
  svg.setAttribute("aria-hidden","true");
  for (const [part,d] of [["corners",MARK_CORNERS],["core",MARK_CORE],["outline",MARK_CORE]]) {
    const path = document.createElementNS(ns,"path");
    path.setAttribute("class",part);
    path.setAttribute("d",d);
    path.setAttribute("pathLength","100");
    svg.append(path);
  }
  return svg;
}
/** A button that shows only an icon. */
function withIcon(b: HTMLButtonElement, title: string, icon: keyof typeof paths) {
  b.title = title;
  b.setAttribute("aria-label", title);
  b.append(drawIcon(icon));
  return b;
}
/** How long something moves here, in milliseconds: the app's one clock (motion.css). Nothing moves with reduced motion. */
const movement = () => parseFloat(window.getComputedStyle?.(document.documentElement).getPropertyValue("--m-short") ?? "") || 0;
/** The same curve for everything that moves in a chat, so that it moves as one: here and as --glide in messages.css. */
const glideCurve = "cubic-bezier(.33,1,.68,1)";

type Person = Open["contacts"][number];
/** The letters a person has in the list and on the question of a first message. */
function avatarOf(c: Pick<Person, "name" | "account">) {
  const words = c.name?.trim().split(/[ _-]+/u).filter(Boolean);
  const letters = words && words.length > 1 ? words.slice(0,2).map(part => Array.from(part)[0]).join("") :
    Array.from(c.name || c.account.slice(2)).slice(0,2).join("");
  const avatar = el("span",letters.toUpperCase(),"avatar");
  avatar.setAttribute("aria-hidden","true");
  return avatar;
}
const archived = new Set<string>();
let expanded = false;
let otherExpanded = false;
let collapsed = false;
function toggleList() {
  // Without a chat only a narrow window has this button. There the list lies over the page.
  if (root.getAttribute("data-thread") !== "true") return root.setAttribute("data-list","false");
  collapsed = !collapsed;
  root.setAttribute("data-slide","true");
  root.setAttribute("data-collapsed", String(collapsed));
  syncListToggle();
  recount?.();
}
function syncListToggle() {
  const toggle = root.querySelector<HTMLButtonElement>(".toggle-list");
  const list = root.querySelector("aside");
  if (!toggle || !list) return;
  list.inert = collapsed;
  toggle.title = collapsed ? "Show conversations" : "Hide conversations";
  toggle.setAttribute("aria-label",toggle.title);
  toggle.setAttribute("aria-expanded",String(!collapsed));
}
function choose(c: Person) {
  if (window.matchMedia?.("(max-width:680px)").matches) collapsed = true;
  void act({action:"show",chat:c.chat});
}
// Also on the page of a new conversation, where the settings unfold.
let unfolded: HTMLElement | undefined;
const settingsShown = () => choosing === "settings" || (!!unfolded?.isConnected && !unfolded.hidden);
// This request only opens a page. An existing account must already be
// unlocked, and every change still needs an action in the private view.
function showAccountSettings() {
  if (waitingForAddress()) return;
  settingsRequested = !!loading;
  if (loading || inbox.state !== "open") return;
  choosing = "settings";
  verifying = false;
  if (message.textContent !== signInHidden) message.textContent = "";
  render(true);
  if (!inbox.signedOut) void act({action:"privacy"},true);
}
function startConversation() {
  choosing = "new";
  verifying = false;
  message.textContent = "";
  render(true);
}

function contacts(view: Open) {
  const bar = el("aside");
  bar.setAttribute("aria-label","Conversations");
  const list = el("div", "", "contacts");
  const title = el("header");
  const modal = el("dialog","","contact-search");
  modal.setAttribute("aria-label","Search conversations");
  const filter = field("Search conversations", "search", false);
  const results = el("div","","matches");
  const searchBar = el("div","","search-field");
  searchBar.append(filter,tool("Close search","close",() => modal.close()));
  modal.append(searchBar, results);
  function find() {
    const term = filter.value.trim().toLowerCase();
    const matches = view.contacts.filter(c => (!c.other || otherExpanded) &&
      [c.name ?? "", c.account].some(n => n.toLowerCase().includes(term)));
    results.replaceChildren();
    for (const c of matches) {
      const row = button(personName(c), () => { modal.close(); choose(c); });
      row.append(el("small", c.account, "account"));
      results.append(row);
    }
    if (!matches.length) results.append(el("p","No matching conversations", "hint"));
  }
  filter.oninput = find;
  modal.onclose = () => { filter.value = ""; results.replaceChildren(); followContact(); };
  modal.onclick = e => { if (e.target === modal) modal.close(); };
  modal.onkeydown = e => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === "Enter" && e.target === filter) {
      e.preventDefault();
      results.querySelector("button")?.click();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const rows = [filter,...results.querySelectorAll("button")];
      const i = rows.indexOf(document.activeElement as HTMLInputElement);
      rows[(i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length].focus();
    }
  };
  function showSearch() {
    filter.value = "";
    find();
    modal.showModal();
    filter.focus();
  }
  // What this person gives to others, one press away on every page of Messages. The check mark says that it is copied.
  let shared: ReturnType<typeof setTimeout> | undefined;
  const give = tool("Copy my contact","copy",async () => {
    const reply = await act({action:"copy"});
    if (!give.isConnected || !reply?.ok || reply.inbox.state !== "open" || !reply.inbox.notice) return;
    status.textContent = reply.inbox.notice;
    clearTimeout(shared);
    show(true);
    shared = setTimeout(() => show(false), 2500);
  },"give");
  const show = (done: boolean) => {
    give.replaceChildren(drawIcon(done ? "sent" : "copy"));
    give.title = done ? "Copied" : "Copy my contact";
    give.setAttribute("data-done",String(done));
  };
  if (view.signedOut) give.hidden = true;
  title.append(el("h1","Conversations"), give,
    tool("New conversation","plus",startConversation),
    tool("Search conversations","search",showSearch));
  if (root.getAttribute("data-thread") !== "true") {
    title.append(tool("Hide conversations","panel",toggleList,"hide-list"));
  }
  const connection = el("small");
  connection.id = "connection";
  connection.setAttribute("role","status");
  let copied: ReturnType<typeof setTimeout> | undefined;
  function showConnection() {
    clearTimeout(copied);
    copied = undefined;
    const label = quietReconnect && !keepOnline ? "" : view.online ? "Connected" : "Offline";
    if (connection.textContent !== label) connection.textContent = label;
    connection.className = view.online ? "online" : "";
  }
  async function copy() {
    showConnection();
    const reply = await act({action:"copy"});
    if (!connection.isConnected || !reply?.ok || reply.inbox.state !== "open" || !reply.inbox.notice) return;
    connection.className = "copied";
    connection.textContent = reply.inbox.notice;
    copied = setTimeout(showConnection, 2500);
  }
  const own = el("div","","own");
  // The server can confirm the name of a new account while this page is open.
  const ownName = el("strong","","display-name");
  const showName = () => {
    ownName.textContent = view.ownName ?? "";
    ownName.hidden = !view.ownName;
  };
  showName();
  const copyButton = button("Copy contact",copy);
  own.append(ownName,el("span",view.account,"account"),connection,button("Lock",lock));
  if (!view.signedOut) own.insertBefore(copyButton,connection);
  bar.append(title,list);

  function togglePin(c: Person) {
    if (pinned.has(c.account)) pinned.delete(c.account);
    else { archived.delete(c.account); pinned.add(c.account); }
    fill();
  }
  const counts = new Map<number, (unread: number) => void>();
  let options: { menu: HTMLDialogElement; person: Person } | undefined;
  function rowFor(c: Person) {
    const selected = c.chat === view.current?.chat;
    const line = el("div","",selected ? "contact-line current" : "contact-line");
    const row = button("",() => choose(c), selected ? "contact selected" : "contact", c);
    row.title = c.name ? c.name + " · " + c.account : c.account;
    row.setAttribute("data-account",c.account);
    if (selected) row.setAttribute("aria-current","true");
    // Keep even the selected row independent of the private transcript.
    row.append(avatarOf(c),el("span",(c.request ? "Request · " : "") + personName(c) +
      (c.closedForIdentity ? " (closed)" : ""),"display-name"));
    if (c.request) row.title = "Message request · " + row.title;
    let badge: HTMLElement | undefined;
    const count = (unread: number) => {
      if (selected && inView()) unread = 0;
      row.setAttribute("aria-label",(c.name || c.account) + (unread ? ", " + unread + " unread" : ""));
      if (!c.other && unread > 0) {
        if (!badge) row.append(badge = el("b","","badge"));
        badge.textContent = unread > 99 ? "99+" : String(unread);
        line.setAttribute("data-unread",c.request ? "request" : "true");
      } else {
        badge?.remove();
        badge = undefined;
        line.removeAttribute("data-unread");
      }
    };
    count(c.unread);
    counts.set(c.chat, count);
    const isPinned = pinned.has(c.account);
    const isArchived = archived.has(c.account);
    const more = tool("Options for " + personName(c),"more",() => {
      const menu = el("dialog","","row-menu");
      menu.setAttribute("aria-label","Conversation options");
      const action = (label: string, callback: () => void) => button(label, () => { menu.close(); callback(); });
      menu.append(action("Open conversation",() => choose(c)),
        action(isPinned ? "Unpin conversation" : "Pin until locked",() => togglePin(c)),
        action(isArchived ? "Unarchive" : "Archive until locked",() => {
          if (isArchived) archived.delete(c.account);
          else { pinned.delete(c.account); archived.add(c.account); }
          fill();
        }));
      if (selected && !view.signedOut) menu.append(action("Contact details",showDetails));
      menu.append(action("Block", () => block(c)));
      menu.onkeydown = e => e.stopPropagation();
      menu.onclick = e => { if (e.target === menu) menu.close(); };
      menu.onclose = () => {
        if (options?.menu === menu) options = undefined;
        menu.remove();
        followContact();
      };
      // The list can reorder while the pointer is over Block.
      options = {menu,person:c};
      bar.append(menu);
      menu.showModal();
      const bounds = more.getBoundingClientRect();
      menu.style.top = Math.max(4,Math.min(bounds.bottom+3,innerHeight-menu.offsetHeight-6))+"px";
      menu.style.left = Math.max(4,bounds.right-menu.offsetWidth)+"px";
    },"more");
    line.append(row,more);
    return line;
  }
  function fill() {
    const active = document.activeElement;
    const focused = list.contains(active) ? active?.closest?.(".contact-line")?.querySelector("button")?.getAttribute("data-account") : null;
    const top = list.scrollTop;
    counts.clear();
    list.replaceChildren();
    const add = (people: Person[]) => {
      for (const c of people) {
        const line = rowFor(c);
        list.append(line);
        if (focused === c.account && document.hasFocus()) line.querySelector("button")?.focus({preventScroll:true});
      }
    };
    const visible = view.contacts.filter(c => !c.other);
    const pins = visible.filter(c => pinned.has(c.account));
    const regular = visible.filter(c => !pinned.has(c.account) && !archived.has(c.account));
    const saved = visible.filter(c => archived.has(c.account));
    if (pins.length) {
      list.append(el("h3","Pinned"));
      add(pins);
      if (regular.length) list.append(el("h3","Other chats"));
    }
    add(regular);
    if (saved.length) {
      const fold = button("Archived (" + saved.length + ")",() => { expanded = !expanded; fill(); },"archived");
      fold.setAttribute("aria-expanded",String(expanded));
      list.append(fold);
      if (expanded) add(saved);
    }
    const other = view.contacts.filter(c => c.other);
    if (other.length) {
      const fold = button("Other requests (" + other.length + ")", () => { otherExpanded = !otherExpanded; fill(); }, "archived");
      fold.setAttribute("aria-expanded",String(otherExpanded));
      list.append(fold);
      if (otherExpanded) add(other);
    }
    if (!view.contacts.length) list.append(el("p","No conversations yet","hint"));
    list.scrollTop = top;
  }
  const update = (next: Open) => {
    const before = view;
    view = next;
    if (!copied || before.online !== next.online) showConnection();
    if (before.ownName !== next.ownName) showName();
    if (next.signedOut) copyButton.remove();
    else if (before.signedOut) own.insertBefore(copyButton,connection);
    let restored = false;
    for (const c of view.contacts) if ((c.request || c.unread) && archived.delete(c.account)) restored = true;
    if (options) {
      const {menu,person} = options;
      if (!view.contacts.some(c => c.chat === person.chat && c.account === person.account && c.name === person.name))
        menu.close();
    }
    if (restored || before === next || before.current?.chat !== next.current?.chat ||
        before.contacts.length !== next.contacts.length ||
        next.contacts.some((c,i) => {
          const prior = before.contacts[i];
          return c.account !== prior.account || c.chat !== prior.chat || c.name !== prior.name ||
            c.closedForIdentity !== prior.closedForIdentity || c.request !== prior.request || c.other !== prior.other;
        })) {
      fill();
      if (modal.open) find();
    } else {
      view.contacts.forEach((c,i) => {
        const same = c.unread === before.contacts[i].unread;
        if (!same || c.chat === view.current?.chat) counts.get(c.chat)?.(c.unread);
      });
    }
  };
  const recountOpen = () => {
    const c = view.contacts.find(c => c.chat === view.current?.chat);
    if (c) counts.get(c.chat)?.(c.unread);
  };
  return { bar, update, modal, own, recount: recountOpen };
}
function showDetails() {
  choosing = "contact";
  verifying = false;
  message.textContent = "";
  render(true);
}

function block(c: Pick<Person, "chat" | "account">) {
  void act({action:"block",chat:c.chat,account:c.account});
}

function blockControl(c: Pick<Person, "chat" | "account">) {
  return button("Block", () => block(c), "danger");
}

/** The other direction on the page of a new conversation: what this person gives to others stands right below what they paste. One press copies it. */
function ownContact(view: Open) {
  const row = el("div","","setup-field own-contact");
  const words = el("span");
  let name = view.ownName, said = "", back: ReturnType<typeof setTimeout> | undefined;
  const press = button("", async () => {
    const reply = await act({ action: "copy" });
    if (!row.isConnected || !reply?.ok || reply.inbox.state !== "open" || !reply.inbox.notice) return;
    status.textContent = said = reply.inbox.notice;
    paint();
    clearTimeout(back);
    back = setTimeout(() => { said = ""; paint(); }, 2500);
  });
  press.title = "Copy your contact";
  press.setAttribute("aria-label", press.title);
  // The code is long and nobody reads it: it is copied, not shown.
  const paint = () => {
    words.textContent = said || (name ? `agenc.ag/chat#${name}…` : press.title);
    press.replaceChildren(words, drawIcon(said ? "sent" : "copy"));
  };
  paint();
  row.append(el("span","Your contact"), press);
  return { row, update(next: Open) { if (next.ownName !== name) { name = next.ownName; paint(); } } };
}

function messageSettings(preferences: HTMLElement, toggle?: () => void) {
  preferences.id = "account-settings";
  preferences.hidden = choosing !== "settings";
  unfolded = preferences;
  const manage = button("Message settings", () => {
    preferences.hidden = !preferences.hidden;
    toggle?.();
    manage.setAttribute("aria-expanded",String(!preferences.hidden));
  });
  manage.setAttribute("aria-expanded",String(!preferences.hidden));
  manage.setAttribute("aria-controls",preferences.id);
  return manage;
}

function settings(view: Open, pane: HTMLElement, own: HTMLElement, restore?: NewForm) {
  const keep = policy(view.history);
  const change = form(
    "Local history",
    "Apply to all chats",
    () => void act({ action: "history", history: keep.value as Keep }),
    el(
      "p",
      "Shortening retention can erase messages you already marked read. Other devices keep their own copies.",
    ),
    keep,
  );
  if (view.signedOut) {
    const controls = el("div"), row = el("div","","setup-submit");
    row.append(button("Remove from this computer…", () => void act({action:"removeLocal",account:view.account}), "danger"),status);
    controls.append(row);
    const preferences = el("section","","account-settings");
    preferences.append(change);
    const manage = messageSettings(preferences);
    const layout = setupScreen("This computer is signed out",
      "The chat server no longer accepts this computer. That happens when you move your account to another one. Your messages stay here.",
      controls,manage,false,pane);
    if (view.current) layout.querySelector(".setup-intro")!.append(tool("Back","close",back,"exit-new"));
    layout.append(preferences);
    return () => {};
  }
  if (openingSeller) {
    const layout = el("section","","setup-screen");
    const intro = el("div","","setup-intro");
    intro.append(el("h1","New conversation"),el("p",`Opening the conversation with ${openingSeller}…`));
    layout.append(intro);
    pane.append(layout);
    return () => {};
  }
  const peer = contactField("Name or account ID");
  peer.setAttribute("aria-description", "You can also paste contact text.");
  const recovery = el("div", "", "details");
  const result = el("div", "", "lookup-result");
  result.setAttribute("role", "status");
  let found: string | undefined;
  const clearResult = () => {
    found = undefined;
    result.replaceChildren();
    recovery.replaceChildren();
  };
  const blockedRow = (account: string, name?: string) => {
    const row = el("div", "", "blocked-person");
    const who = el("div");
    if (name) who.append(el("strong", name, "display-name"));
    who.append(el("span", account, "account"));
    const unblock = button("Unblock", async () => {
      const reply = await act({ action: "unblock", account });
      if (reply && reply.ok && result.isConnected && found === account) {
        found = undefined;
        result.replaceChildren(el("p", "Unblocked. Search again to start a conversation."));
      }
    });
    unblock.setAttribute("aria-label", "Unblock " + account);
    row.append(who, unblock);
    return row;
  };
  const find = async (continueWith?: string) => {
      if (!peer.value.trim()) return;
      clearResult();
      const typed = peer.value;
      const reply = await act({ action: "open", account: typed.includes(":") ? typed : typed.trim(),
        ...(continueWith && { continueWith }) });
      if (!peer.isConnected || peer.value !== typed || !reply || reply.ok) return;
      if (reply.confirmAccount) {
        result.replaceChildren(el("p", reply.error), button("Continue", () => {
          if (peer.value === typed) void find(reply.confirmAccount);
        }, "confirm-account"));
        return;
      }
      // Only offer the ID resolved by the host, never the typed name.
      const id = reply.checkAccount;
      if (id) {
        result.replaceChildren(button("Contact details", async () => {
          const known = view.contacts.find(person => person.account === id);
          if (known) {
            const answer = await act({ action: "show", chat: known.chat });
            if (answer?.ok && answer.inbox.state === "open" && answer.inbox.current?.account === id) {
              pastedContact = typed;
              showDetails();
            }
            return;
          }
          // No chat was opened. A correction still needs an explicit decision.
          const input = contactField("Contact text");
          recovery.replaceChildren(el("h2", "Contact details"), el("span", id, "account"), el("p", "Not checked yet."),
            form("Check contact", "Check and open", () => void act({ action: "checkFirstContact", account: id, text: input.value }),
              el("p", "Ask for their contact text and paste it here."), input));
          input.focus();
        }));
        return;
      }
      if (!reply.blockedAccount) return;
      found = reply.blockedAccount;
      result.replaceChildren(el("p", reply.error), blockedRow(reply.blockedAccount));
  };
  const start = form("", "Find account", () => void find(),
    setupField(peer, "Name or contact text", "Paste their contact"), result);
  const submit = start.querySelector("button")!;
  submit.disabled = true;
  peer.oninput = () => {
    clearResult();
    if (!loading) message.textContent = "";
    submit.disabled = !peer.value.trim();
    followContact();
  };
  const privacy = el("section", "", "details");
  const choice = (title: string, value: "everybody" | "contacts") => {
    const x = button(title, () => void choosePrivacy(value));
    const press = x.onclick as () => void;
    // Say so at once, also while the press waits for a refresh.
    x.onclick = () => {
      if (waitingForAddress()) return;
      if (document.hasFocus()) {
        wished = value;
        notePrivacy(wait);
      }
      press();
    };
    return x;
  };
  const everyone = choice("Everyone", "everybody");
  const only = choice("Only my contacts", "contacts");
  const unanswered = el("p","Requests you have not answered stay hidden.");
  const published = el("p","“Only my contacts” keeps strangers from writing even while your name is public.");
  const problem = el("p");
  problem.setAttribute("role","status");
  let allowed: Open["directMessages"];
  let pending = false;
  paintPrivacy = () => {
    problem.textContent = privacyNote || (pending ? "Waiting for the server to confirm the change." :
      allowed === null ? "Could not confirm this setting with the server." :
      allowed === "nobody" ? "The server currently allows no one to write to you." : "");
    problem.hidden = !problem.textContent;
  };
  const choices = el("div", "", "privacy-choices");
  choices.append(everyone, only);
  privacy.append(el("h2","Who can write to you"), choices, unanswered, published, problem);
  const blocked = el("section", "", "details");
  const unnamed = el("p","Your name is not confirmed for search. Share your account ID instead.");
  let previous: Open["blocked"];
  const update = (next: Open) => {
    unnamed.hidden = next.discoverable === true;
    everyone.setAttribute("aria-pressed", String(next.directMessages === "everybody"));
    only.setAttribute("aria-pressed", String(next.directMessages === "contacts"));
    unanswered.hidden = next.directMessages !== "contacts";
    published.hidden = !next.listed;
    allowed = next.directMessages;
    if (privacyNote === unchanged && wished && allowed === wished) privacyNote = "";
    pending = !!next.privacyPending;
    paintPrivacy?.();
    const people = next.blocked ?? [];
    if (previous?.length === people.length && previous.every((p, i) =>
      p.account === people[i].account && p.name === people[i].name)) return;
    previous = people;
    if (!people.length) {
      if (choosing === "settings") blocked.replaceChildren(el("h2","Blocked contacts"), el("p","No blocked contacts."));
      else blocked.replaceChildren();
      return;
    }
    blocked.replaceChildren(el("h2", "Blocked contacts"), ...people.map(p => blockedRow(p.account, p.name)));
  };
  const account = el("div", "", "details");
  if (view.managed) {
    account.append(unnamed, el("p", "Only a Mac with Touch ID can show the sign-in code for another computer."));
    if (view.canReveal) account.append(button("Show my sign-in for another computer", () => {
      account.append(message);
      void act({action:"reveal"});
    }));
    // The page of the settings has its own line for this.
    const working = el("p");
    working.setAttribute("role","status");
    account.append(button("Delete my account…", async () => {
      account.append(message);
      if (choosing !== "settings") working.textContent = wait;
      await act({action:"delete",account:view.account});
      working.textContent = "";
    }, "danger"),working);
  }
  if (choosing === "settings") {
    const layout = el("section","","setup-screen private-preferences");
    const header = el("div","","setup-intro");
    header.append(el("h1","Account and privacy"),tool("Back","close",back,"exit-new"));
    const preferences = el("section","","account-settings");
    preferences.append(own,addressSwitch(),connectionNotice(true),privacy,change,blocked,account);
    layout.append(header,preferences,status,message);
    pane.append(layout);
    return update;
  }
  if (!view.current || choosing === "new") {
    const preferences = el("section","","account-settings");
    const manage = messageSettings(preferences, () => {
      if (preferences.hidden && account.contains(message)) start.append(message);
      if (!preferences.hidden) void act({action:"privacy"},true);
    });
    readForm = () => ({ owner:view.account, peer:peer.value, history:keep.value, expanded:!preferences.hidden });
    if (savedForm?.owner === view.account) {
      restore ??= savedForm;
      savedForm = undefined;
    }
    if (restore) {
      peer.value = restore.peer;
      submit.disabled = !peer.value.trim();
      keep.value = restore.history;
      preferences.hidden = !restore.expanded;
      manage.setAttribute("aria-expanded", String(!preferences.hidden));
    }
    const layout = setupScreen("New conversation",
      "Paste their contact text to check their account. You can also enter a Messages name or full account ID.",
      start,manage,true,pane);
    const mine = ownContact(view);
    start.insertBefore(mine.row, start.querySelector(".setup-submit"));
    layout.append(connectionNotice(false,true));
    preferences.append(own,addressSwitch(),privacy,blocked,change,account);
    layout.append(recovery, preferences);
    if (view.current) {
      const close = tool("Back","close",back,"exit-new");
      layout.querySelector(".setup-intro")!.append(close);
    }
    return (next: Open) => { mine.update(next); update(next); };
  }
  const c = view.current;
  // The layout of the page of a new conversation: one column, small headings, each field with its button in one row.
  const page = el("section", "", "setup-screen contact-page");
  const key = {chat:c.chat,account:c.account};
  const intro = el("div", "", "setup-intro");
  // The saved name stands on top. The bar above already says that these are the contact details.
  intro.append(el("h1",personName(c)),tool("Back","close",back,"exit-new"));
  page.append(intro,el("span", c.account,"account"),
    ...(c.checked && c.contactName && c.contactName !== c.name ? [el("strong", c.contactName)] : []),
    el("p", c.checked && !c.codeMismatch ? "Checked with the contact code." : c.marketName ? "Named by a seller in Market." : "Not checked yet."));
  if (c.renamed) page.append(el("p", "Now calls itself " + c.renamed + ", not checked."));
  if (c.cannotCheck) page.append(el("p", "This version of Messages cannot check contacts. Update AgenC and try again."));
  if (c.changed && !c.codeRequired) page.append(el("p", "Accepting the new identity can send waiting messages."));
  else if (c.codeMismatch) page.append(el("p", c.changed ? "Their identity changed. Sending is paused." : "The code did not match. Sending is paused."));
  const remembered = (name:string, input:HTMLInputElement) => {
    const key = editKey(view.account,c,name);
    input.value = heldEdits.get(key) ?? input.value;
    heldEdits.delete(key);
    const previous = keepDetails;
    keepDetails = () => { previous?.(); heldEdits.set(key,input.value); };
  };
  if (!c.cannotCheck && !verifying) {
    const input = contactField("Contact text");
    input.value = pastedContact;
    remembered("contact",input);
    pastedContact = "";
    page.append(form("Check contact", c.changed && !c.codeRequired ? "Check and accept new identity" : "Check code",
      () => void act({ action: "checkContact", ...key, text: input.value }),
      el("p", "Ask for their contact text and paste it here."), input));
  }
  if (c.changed && c.safety && !c.codeRequired && !c.codeMismatch && !c.checked)
    page.append(button("Accept new identity", () => void act({ action: "acceptIdentity", ...key })));
  if (!c.changed && c.safety && !c.codeMismatch) {
    if (c.verified && !c.checked && !c.marketName) {
      const compared = el("div", "", "compare");
      compared.append(el("h2", "Verified safety number"), el("strong", c.safety));
      page.append(compared);
    } else if (!c.checked) page.append(comparison(c,remembered));
  }
  const label = field("Local name","text",false);
  label.maxLength = 64;
  label.placeholder = "Only on this computer";
  label.value = c.label ?? "";
  remembered("label",label);
  const end = el("div", "", "contact-end");
  const fallback = el("small");
  fallback.setAttribute("role", "status");
  const prepared = el("p", "", "report-text");
  end.append(encryptionNotice(), blockControl(c), button("Report", async () => {
    const generation = epoch;
    const text = await api.request({ action:"report", chat:c.chat }).catch(() => undefined);
    if (!end.isConnected || epoch !== generation) return;
    fallback.textContent = "Or write to legal@agenc.ag.";
    prepared.textContent = typeof text === "string" ? text : "";
  }), fallback, prepared);
  page.append(form("Local name","Save name", () => void act({action:"label", ...key, label:label.value.trim()}),label),end);
  pane.append(page);
  return () => {};
}
// In words only what the person has to know or do. A line that waits or left has its mark, and these words for screen readers.
const states: Record<Line["state"], { shown?: string; spoken?: string; mark?: "sent" | "waiting" | "alert" }> = {
  received: {},
  queued: { shown: "Queued on this device", mark: "waiting" },
  sending: { spoken: "Not sent yet", mark: "waiting" },
  unsure: { shown: "Unconfirmed", mark: "alert" },
  failed: { shown: "Failed", mark: "alert" },
  // AgenC knows only that it left. It never claims that it arrived or was read.
  sent: { spoken: "Sent", mark: "sent" },
  notice: {},
};
function sameWords(a: Line, b: Line) {
  return a.id === b.id && a.text === b.text && a.hidden === b.hidden && a.mine === b.mine && (a.state === "notice") === (b.state === "notice");
}
function sameLine(a: Line, b: Line) {
  return sameWords(a, b) && a.state === b.state && a.time === b.time;
}
// One to three emoji alone stand larger. The "v" flag knows whole emoji, with skin tones, flags and joined ones.
const onlyEmoji = new RegExp("^\\p{RGI_Emoji}{1,3}$", "v");
type Drawn = { node: HTMLElement; line: Line; change(next: Line, signedOut?: boolean): void };
function showLine(m: Line, contact: Person, signedOut?: boolean): Drawn {
  const node = el("article", "", m.state === "notice" ? "notice" : m.mine ? "mine" : "");
  // Seen, the side of the chat says who wrote. App notices have their own colour.
  if (!m.mine && m.state === "received") node.append(el("small", "From " + personName(contact), "visually-hidden"));
  const bubble = el("div", "", "bubble");
  bubble.setAttribute("dir", "auto");
  bubble.append(el("div", m.text, "words"));
  if (onlyEmoji.test(m.text.trim())) bubble.setAttribute("data-emoji", "");
  if (m.hidden) bubble.append(el("small", `${m.hidden} hidden ${m.hidden === 1 ? "character" : "characters"} removed`, "removed"));
  const stamp = el("small", "", "stamp");
  const word = el("span"), clock = el("span"), mark = el("span", "", "mark"), spoken = el("span", "", "visually-hidden");
  stamp.append(word, clock, ...(m.mine && m.state !== "notice" ? [mark] : []), spoken);
  bubble.append(stamp);
  node.append(bubble);
  const drawn: Drawn = { node, line: m, change(next, signedOut) {
    const before = states[drawn.line.state].mark, state = states[next.state], time = new Date(next.time);
    const label = signedOut && next.state === "queued" ? "Not sent" : state.shown ?? "";
    // Keep the stamp still through the change of mark, then give back the label and its gap.
    const duration = word.textContent && !label ? movement() : 0;
    if (duration) {
      word.style.minWidth = word.getBoundingClientRect().width + "px";
      const release = () => word.removeAttribute("style");
      word.onanimationend = word.onanimationcancel = release;
      // A hidden pane can miss both events. The delay and glide each take one step.
      window.setTimeout(release, 2 * duration + 50);
    } else if (label) word.removeAttribute("style");
    word.textContent = label;
    word.className = next.state;
    clock.textContent = Number.isFinite(+time) ? time.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
    spoken.textContent = state.spoken ?? "";
    // A clock that shows stays as it is. One that was still to come shows at once beside its words.
    if (state.mark && (before !== state.mark || !mark.childElementCount || drawn.line.state === "sending" && next.state !== "sending")) {
      const old = mark.lastElementChild, icon = drawIcon(state.mark);
      icon.setAttribute("class", state.mark);
      // An ordinary send takes about a second, also over the private connection. Only one that lasts shows its clock.
      if (next.state === "sending") {
        icon.setAttribute("data-soon", "");
        icon.style.animationDelay = Math.min(600, Math.max(0, +time + 600 - Date.now())) + "ms";
      }
      const duration = old && before === "waiting" && state.mark === "sent" ? movement() : 0;
      if (duration) {
        // The clock goes where it stands while the check draws itself, once.
        const gone = old!.animate([{ opacity: getComputedStyle(old!).opacity }, { opacity: 0 }], { duration: duration / 2, fill: "forwards" });
        gone.onfinish = () => old!.remove();
        mark.append(icon);
        const path = icon.firstElementChild!;
        path.setAttribute("pathLength", "1");
        path.animate([{ strokeDasharray: "1 2", strokeDashoffset: "1" }, { strokeDasharray: "1 2", strokeDashoffset: "0" }],
          { duration: duration * 1.2, easing: glideCurve });
      } else mark.replaceChildren(icon);
    }
    drawn.line = next;
  } };
  drawn.change(m, signedOut);
  return drawn;
}
/** Puts the wanted nodes in place and leaves those alone that already stand there. */
function arrange(place: HTMLElement, wanted: HTMLElement[]) {
  const stay = new Set<Element>(wanted);
  for (const node of [...place.children]) if (!stay.has(node)) node.remove();
  wanted.forEach((node, i) => { if (place.children[i] !== node) place.insertBefore(node, place.children[i] ?? null); });
}
const pause = 5 * 60_000;
/** The day stands above its first line. Lines of one person that follow each other within five minutes stand together. */
function compose(drawn: Drawn[]) {
  const now = new Date(), today = now.toDateString();
  now.setDate(now.getDate() - 1);
  const yesterday = now.toDateString();
  const set = (x: Drawn | undefined, name: string, value?: string) => {
    if (value === undefined) x?.node.removeAttribute(name);
    else if (x?.node.getAttribute(name) !== value) x?.node.setAttribute(name, value);
  };
  let day = "";
  drawn.forEach((x, i) => {
    const time = new Date(x.line.time), date = Number.isFinite(+time) ? time.toDateString() : day;
    const above = drawn[i - 1], fresh = date !== day;
    set(x, "data-day", !fresh ? undefined : date === today ? "Today" : date === yesterday ? "Yesterday" : time.toLocaleDateString([], {dateStyle:"medium"}));
    day = date;
    const together = !!above && !fresh && above.line.mine === x.line.mine && above.line.state !== "notice" && x.line.state !== "notice" &&
      !(Math.abs(+time - +new Date(above.line.time)) >= pause);
    set(above, "data-followed", together ? "" : undefined);
    set(x, "data-joined", together ? "" : undefined);
  });
  set(drawn.at(-1), "data-followed");
}
function back() {
  choosing = verifying = false;
  message.textContent = privacyNote = "";
  render(true);
}

function composer(c: Thread, pane: HTMLElement, whisper: HTMLButtonElement) {
  if (uncertain.has(c.account)) {
    const warning = el("p", "Delivery unconfirmed. Check this conversation before sending again. A new copy may arrive twice.", "warning");
    warning.setAttribute("role", "alert");
    pane.append(
      warning,
      button("I checked the conversation", () => {
        uncertain.delete(c.account);
        back();
      }),
    );
    return;
  }
  const input = el("textarea");
  input.setAttribute("aria-label", "Message");
  input.setAttribute("aria-describedby", "send-hint");
  input.value = draft;
  // maxlength silently truncates a paste and counts UTF-16 units, not bytes.
  const limit = "The server allows up to 16,384 bytes per message. Your draft is still here.";
  function tooLong() {
    if (input.value.length > 16384 || new TextEncoder().encode(input.value).length > 16384) {
      message.textContent = limit;
      return true;
    }
    if (message.textContent === limit) message.textContent = "";
    return false;
  }
  input.spellcheck = false;
  // The text layer and the writing cursor of a chat with an agent. The field itself keeps the draft.
  const area = el("div", "", "message-area");
  const shown = el("div", "", "message-text");
  shown.setAttribute("aria-hidden", "true");
  const written = el("span");
  const lastLine = el("span");
  shown.append(written, lastLine);
  const layer = el("div", "", "composer-caret-layer");
  layer.setAttribute("aria-hidden", "true");
  const mark = el("span", "", "composer-caret");
  mark.append(el("span", "", "composer-caret-shape"));
  layer.append(mark);
  area.append(shown, input, layer);
  const cursor = drawWritingCursor(input, shown, layer);
  input.onscroll = () => { shown.scrollTop = input.scrollTop; };
  const submit = el("button", "", "accent");
  submit.type = "button";
  // It rests from its first frame on. Otherwise it fades from ready to resting whenever a chat opens.
  submit.disabled = true;
  // The arrow of a chat with an agent. It rests while there is nothing to send.
  const icon = document.createElementNS("http://www.w3.org/2000/svg","svg");
  icon.setAttribute("viewBox","0 0 16 16");
  icon.setAttribute("aria-hidden","true");
  const arrow = document.createElementNS("http://www.w3.org/2000/svg","path");
  arrow.setAttribute("d","M8 12.6V3.6M4.2 7.4 8 3.6l3.8 3.8");
  icon.append(arrow);
  submit.append(icon);
  // Whisper's own button, the same moving wave at the same place as in a chat with an agent.
  const capsule = el("button","","composer-action composer-mic");
  capsule.type = "button";
  capsule.hidden = true;
  capsule.setAttribute("data-action","whisper-stop");
  const visual = el("span","","composer-action-visual");
  visual.setAttribute("data-visible","true");
  visual.setAttribute("aria-hidden","true");
  const around = el("span","","composer-action-whisper-hover");
  const circle = el("span","","composer-action-whisper");
  const surface = el("canvas","","composer-action-whisper-wave");
  surface.width = WAVE_WIDTH;
  surface.height = WAVE_HEIGHT;
  circle.append(surface, el("span","","composer-action-whisper-square"));
  around.append(circle);
  visual.append(around);
  capsule.append(visual);
  let wave: ReturnType<typeof drawWhisperWave> | undefined;
  // The wave shows what Whisper does. The words are for screen readers.
  const indicator = el("small","","dictation-status visually-hidden");
  indicator.setAttribute("role","status");
  let connected = true;
  let held = false;
  let phase: Phase = "idle";
  function repaint() {
    // Oversized drafts stay editable in the native field. Avoid a second
    // layout of the entire paste on every keystroke or incoming message.
    const large = input.value.length > 16384;
    const text = large ? "" : input.value;
    input.style.color = large ? "var(--ink)" : "";
    if (written.textContent !== text) written.textContent = text;
    lastLine.textContent = !large && (!text || text.endsWith("\n")) ? "\u200b" : "";
    shown.scrollTop = input.scrollTop;
    cursor.refresh();
    const speaking = phase !== "idle";
    const label = connected ? "Send" : "Queue";
    submit.setAttribute("aria-label",label);
    submit.title = label;
    submit.disabled = speaking || !input.value.trim() || input.disabled || input.readOnly || held;
    capsule.title = phase === "starting" ? "Cancel starting Whisper" : "Stop Whisper";
    capsule.setAttribute("aria-label",capsule.title);
    // Whoever stops it with the keyboard goes on in the field.
    if (!speaking && document.activeElement === capsule) input.focus();
    capsule.hidden = !speaking;
    whisper.title = phase === "idle" ? "Turn on Whisper" : phase === "starting" ? "Cancel Whisper startup" : "Turn off Whisper";
    whisper.setAttribute("aria-pressed",String(speaking));
    whisper.disabled = !speaking && (input.disabled || input.readOnly);
    if (speaking) wave ??= drawWhisperWave(circle, surface, () => {
      const { whisperWave, whisperIntensity } = document.documentElement.dataset;
      return { active: phase !== "idle", preparing: phase === "starting",
        phase: phase === "transcribing" ? "processing" : "listening",
        config: { waveStyle: isWhisperWaveStyle(whisperWave) ? whisperWave : "aurora",
          intensity: (whisperIntensity ?? "balanced") as WhisperIntensity } };
    }, voice.speech);
    wave?.refresh();
    indicator.textContent = phase === "listening" ? "Listening…" : phase === "starting" ? "Starting Whisper…" :
      phase === "transcribing" ? "Transcribing…" : "";
  }
  function edited() {
    waitingSend = undefined;
    if (heldDraft?.peer === c.account && heldDraft.chat === c.chat) heldDraft = undefined;
    draft = input.value;
    if (voiceNote && message.textContent === voiceNote) message.textContent = "";
    if (tooLong()) return;
    if (inbox.state === "open" && !inbox.signedOut && (inbox as Open).draft !== undefined &&
        !input.disabled) {
      const text = draft, generation = epoch;
      void api.request({ action:"draft", owner:inbox.account, account:c.account, chat:c.chat, safety:c.safety, text })
        .catch(() => undefined).then(saved => {
          if (epoch !== generation || !input.isConnected || input.value !== text || input.readOnly) return;
          const failed = "Could not save this draft. Check your keychain and disk space.";
          if (saved === false) message.textContent = failed;
          else if (saved && message.textContent === failed) message.textContent = "";
        });
    }
  }
  let voiceNote = "";
  const voice = dictation(api.whisper,
    () => input.isConnected && !input.disabled && !input.readOnly && document.hasFocus() &&
      document.visibilityState === "visible",
    (next,error) => { phase = next; repaint(); if (error) message.textContent = voiceNote = error; },
    text => {
      // Spoken words follow what is already written. Nothing is sent by itself.
      input.value += (input.value && !/\s$/.test(input.value) ? " " : "") + text;
      edited();
      repaint();
      input.focus();
    });
  const blur = () => voice.cancel();
  window.addEventListener("blur",blur);
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") voice.cancel(); };
  window.addEventListener("keydown",escape);
  disposeVoice = () => {
    window.removeEventListener?.("blur",blur);
    window.removeEventListener?.("keydown",escape);
    voice.dispose();
    wave?.stop();
    cursor.stop();
  };
  // The place to write keeps its cursor while a button is pressed.
  submit.onmousedown = capsule.onmousedown = whisper.onmousedown = event => event.preventDefault();
  capsule.onclick = event => { if (!waitingForAddress() && event?.isTrusted && phase !== "idle") void voice.toggle(); };
  whisper.hidden = !api.whisper;
  whisper.onclick = event => {
    if (waitingForAddress() || !event?.isTrusted || !input.isConnected) return;
    if (phase === "idle" && voiceNote && message.textContent === voiceNote) message.textContent = "";
    void voice.toggle();
  };
  submit.onclick = () => {
    if (waitingForAddress() || !input.isConnected || !document.hasFocus() || input.disabled || input.readOnly) return;
    if (phase !== "idle" || !input.value.trim()) return;
    if (tooLong()) return;
    if (loading === "refresh") {
      waitingSend = { input, text: input.value };
      input.focus();
      return;
    }
    if (loading) return;
    input.focus();
    if (heldDraft?.peer === c.account && heldDraft.chat === c.chat) heldDraft = undefined;
    input.readOnly = true;
    submit.disabled = true;
    void act({ action: "send", chat: c.chat, account: c.account, text: input.value });
  };
  editor = { input, submit, repaint };
  input.oninput = () => {
    if (!input.isConnected || input.readOnly) return;
    edited();
    voice.cancel();
    repaint();
  };
  input.onkeydown = (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    if (waitingForAddress() || !input.value.trim() || phase !== "idle" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    // Goes out once, as soon as the other device has been checked.
    if (held && document.hasFocus() && !input.disabled && !input.readOnly) waitingSend = { input, text: input.value };
    else submit.click();
  };
  const footer = el("footer");
  const hint = el("small");
  hint.id = "send-hint";
  hint.className = "visually-hidden";
  footer.append(area, capsule, submit, indicator);
  pane.append(footer, hint);
  return (thread: Thread, online: boolean, signedOut = false) => {
    const closed = signedOut || !!thread.request || !thread.safety || thread.changed || !!thread.codeMismatch;
    // A check of the other device only holds back the sending. It lasts a moment
    // in every new conversation, and whoever is writing then keeps the field.
    held = thread.checkingDevice && !closed;
    input.disabled = closed || (!!thread.stopped && !held);
    input.placeholder = input.disabled ? "Sending is paused" : "";
    // Presentation only. A change in the actual online state still
    // cancels Enter during a refresh and never replays a queued line.
    connected = online || !!quietReconnect;
    if (input.disabled) voice.cancel();
    repaint();
    hint.textContent = online ? "Enter to send · Shift+Enter for a new line" :
      "Enter to queue on this device. Messages sends it once connected.";
    hint.hidden = input.disabled || (!!quietReconnect && !keepOnline);
  };
}

function comparison(c: Thread, remember: (name:string, input:HTMLInputElement) => void) {
    const compare = el("div", "", "compare");
    compare.append(
      el("h2", "Safety number"),
      el("p", "Compare this entire safety number with the other person in a separate trusted channel."),
      el("strong", c.safety),
    );
    if (verifying) {
      const check = field("Last six digits from your contact");
      remember("digits",check);
      check.inputMode = "numeric";
      check.pattern = "[0-9]{6}";
      const confirm = form(
        "Verify contact",
        "The complete numbers match",
        () => {
          if (!/^[0-9]{6}$/.test(check.value) || check.value !== c.safety.replace(/ /g, "").slice(-6)) {
            message.textContent = "Numbers differ. Do not send.";
            check.select();
            return;
          }
          void act({ action: "verify", chat: c.chat, account: c.account, number: c.safety });
        },
        check,
      );
      confirm.append(button("Cancel", back));
      compare.append(confirm);
    } else {
      compare.append(button("Compare numbers", () => {
        verifying = true;
        message.textContent = "";
        render(true);
      }));
    }
    return compare;
}

// A return from Details or older messages keeps the arrow keys without the Tab outline.
function focusLines(lines: HTMLElement | null) {
  lines?.setAttribute("data-returned", "");
  lines?.focus({ preventScroll: true });
}

function conversation(c: Thread, pane: HTMLElement, sidebar: ReturnType<typeof contacts>, signedOut = false) {
  const header = el("header","","chat-title");
  const safety = c.changed || c.codeMismatch ? "Identity changed" :
    c.verified && c.safety && !c.marketName ? "Encrypted · Verified contact" : "Encrypted · Not compared yet";
  const details = button("Details",showDetails,"details-trigger");
  details.setAttribute("aria-label","Details");
  details.title = safety + " · Contact details";
  const person = el("strong",personName(c),"display-name");
  person.title = details.title;
  const check = el("small",safety,"visually-hidden");
  const title = el("div","","title-person");
  title.append(person,check,details);
  const space = el("div","","drag-space");
  // Dictation starts where it starts in a chat with an agent.
  const whisper = tool("Whisper mode","whisper",() => {},"whisper-mode");
  whisper.hidden = true;
  let muted = !!c.muted;
  const bell = button("",async () => {
    if (inbox.state !== "open" || inbox.signedOut) return;
    bell.disabled = true;
    const next = !muted;
    const saved = await api.request({action:"mute",owner:inbox.account,account:c.account,chat:c.chat,muted:next})
      .catch(() => false);
    if (!bell.isConnected || inbox.state !== "open" || !inbox.current) return;
    bell.disabled = !!inbox.signedOut;
    if (saved !== true) {
      message.textContent = "Could not save notification settings. Try again.";
      return;
    }
    inbox.current.muted = next;
    paintBell(inbox.current);
  },"tool");
  function paintBell(thread: Thread) {
    muted = !!thread.muted;
    bell.replaceChildren();
    withIcon(bell,muted ? "Turn notifications on" : "Mute notifications",muted ? "muted" : "bell");
  }
  bell.disabled = signedOut;
  paintBell(c);
  const toggle = tool("Conversations","panel",toggleList,"toggle-list");
  header.append(title,space,whisper,bell,tool("Lock Messages","lock",lock),toggle);
  root.append(header);
  syncListToggle();
  const identity = c.changed ? el("p", "Identity changed. Sending is paused. Check with your contact separately.", "warning") :
    !c.safety ? el("p", "Waiting for a safety number.") : undefined;
  if (c.changed && identity) {
    identity.setAttribute("role", "alert");
    identity.append(button("Contact details", showDetails));
  }
  if (identity) pane.append(identity);
  const warning = el("div", "", "warning");
  warning.setAttribute("role", "status");
  const lines = el("section", "", "lines");
  lines.tabIndex = 0;
  lines.setAttribute("aria-label", "Conversation");
  // A click among the lines is no keyboard focus. Only the Tab key brings the frame.
  lines.onpointerdown = () => lines.setAttribute("data-clicked","");
  lines.onblur = () => {
    // The window can lose focus and come back to this same element without Tab.
    if (!document.hasFocus()) return;
    lines.removeAttribute("data-clicked");
    lines.removeAttribute("data-returned");
  };
  const read = el("div", "", "read");
  const history = el("small");
  // As in a chat with an agent: who has scrolled up gets an arrow back to the newest line.
  const jump = withIcon(button("", () => {
    jump.setAttribute("data-going", "");
    // Its exit lasts as long as the glide. Whoever turns back on the way gets it again.
    window.setTimeout(() => jump.removeAttribute("data-going"), 900);
    if (lines.scrollTo && !window.matchMedia?.("(prefers-reduced-motion:reduce)").matches)
      return lines.scrollTo({ top: lines.scrollHeight, behavior: "smooth" });
    following = true;
    position(0);
  }, "jump"), "Jump to the latest message", "down");
  // The message field keeps the cursor.
  jump.onmousedown = event => event.preventDefault();
  const jumpPlace = el("div", "", "jump-place");
  jumpPlace.hidden = true;
  jumpPlace.append(jump);
  const showJump = () => {
    jumpPlace.hidden = following || lines.scrollHeight - lines.clientHeight - lines.scrollTop < 90;
  };
  pane.append(warning, lines, jumpPlace, message, read);
  const overflow = el("small");
  if (c.request && !signedOut) {
    // A question like the ones in a chat with an agent, in the place and the shape of the text box that follows the yes.
    const ask = el("section","","request");
    const head = el("h2","","request-head");
    head.id = "request-title";
    ask.setAttribute("aria-labelledby",head.id);
    head.append(avatarOf(c),el("span",personName(c),"display-name"),el("span","wants to chat"));
    const known = !!c.checked && !c.codeMismatch;
    const foot = el("div","","request-foot");
    const answers = el("div","","request-answers");
    answers.append(blockControl(c),button("Accept",() => void act({action:"answer",chat:c.chat,account:c.account})));
    if (!known) {
      head.append(el("small","Not checked yet"));
      foot.append(button("Check contact",showDetails));
    }
    foot.append(answers);
    // A name can look like the one of somebody else. The account can not.
    ask.append(head,el("span",c.account,"account"),el("p","Accept to write back. They can't see that you read this."),
      el("p","AgenC never asks for passwords or recovery codes in Messages."),overflow,foot);
    pane.append(ask);
  }
  if (c.marketName) pane.append(el("p", marketNotice(c.marketName), "warning"));
  const updateComposer = c.request ? undefined : composer(c, pane, whisper);
  history.className = "retention";
  // One line in the box says what it keeps, or for now what the connection is doing. Nothing stands around the box.
  (pane.querySelector("footer") ?? pane).append(connectionNotice(false), status, ...(c.request ? [] : [history]));
  let reading: number | null = null;
  // The line the wait runs for, and one that was looked at long enough while the host was still busy.
  let waiting: number | null = null, looked: number | null = null;
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    timer = undefined;
    const through = previous?.readThrough;
    if (through == null || through === reading || previous?.request || previous?.changed ||
        previousHistory === "until-read" || !document.hasFocus() || document.visibilityState !== "visible") return;
    waiting = through;
    timer = window.setTimeout(async () => {
      timer = undefined;
      if (!lines.isConnected || !lines.clientHeight || root.querySelector("dialog[open]") || document.visibilityState !== "visible" ||
          (root.getAttribute("data-collapsed") === "false" && window.matchMedia?.("(max-width:680px)").matches) ||
          !document.hasFocus() || document.querySelector("main") !== root ||
          lines.scrollHeight - lines.clientHeight - lines.scrollTop > 2 + rest) return;
      // A send on its way holds the host. The snapshot after it then counts the line without a second wait.
      looked = through;
      if (previous?.readThrough !== through || loading) return;
      looked = null;
      reading = through;
      const reply = await act({ action: "read", chat: c.chat, through }, true);
      // The host may have lost focus since the last check. Let the next
      // focused snapshot schedule a fresh dwell for a refused boundary.
      if (!reply || !reply.ok) reading = null;
    }, through === looked ? 0 : 850);
  };
  // A status line can shrink the viewport before the next snapshot arrives.
  // Remember the reader's position independently of that layout change.
  let following = c.unread <= 40;
  let writtenTop = 0;
  inView = () => {
    const now = inbox.state === "open" ? inbox.current : null;
    return following && !!now && now.chat === c.chat && !now.request && !now.changed &&
      // The host offers no boundary for lines that are not shown, and none while an own line is on its way.
      (!now.unread || now.readThrough !== null || now.lines.some(l => l.mine && (l.state === "queued" || l.state === "sending"))) &&
      inbox.state === "open" && inbox.history !== "until-read" &&
      !(root.getAttribute("data-collapsed") === "false" && window.matchMedia?.("(max-width:680px)").matches);
  };
  recount = () => {
    sidebar.recount();
    tellViewing(inView() ? c.chat : null);
  };
  // New lines come up together with those above them instead of jumping: `rest` is how far the end still is.
  let rest = 0, gliding = 0;
  const position = (top: number) => {
    lines.scrollTop = !following ? top : rest ? lines.scrollHeight - lines.clientHeight - rest : lines.scrollHeight;
    writtenTop = lines.scrollTop;
    showJump();
  };
  const arrive = () => {
    if (gliding) cancelAnimationFrame(gliding);
    rest = gliding = 0;
  };
  const glide = (duration: number, distance: number) => {
    if (!(distance > 1)) return;
    const from = Math.min(distance, lines.clientHeight / 2), start = performance.now();
    const step = () => {
      if (!following) return arrive();
      rest = from * Math.max(0, 1 - (performance.now() - start) / duration) ** 3;
      position(0);
      gliding = rest ? requestAnimationFrame(step) : 0;
    };
    step();
  };
  lines.onscroll = () => {
    const own = lines.scrollTop === writtenTop;
    if (!own) {
      const before = following;
      // Growing the viewport can clamp scrollTop down without the reader scrolling.
      following = (following || lines.scrollTop > writtenTop) &&
        lines.scrollHeight - lines.clientHeight - lines.scrollTop <= 2 + rest;
      writtenTop = lines.scrollTop;
      if (before !== following) recount?.();
    }
    showJump();
    // A line that glides in counts as read from its arrival on. Else its number would show for a moment beside Messages.
    if (!own || timer === undefined) schedule();
  };
  let height = 0;
  const observer = new ResizeObserver(() => {
    height = lines.clientHeight;
    if (following) position(0);
    else showJump();
    // The text box grows while the reader writes. That does not begin the wait again.
    if (timer === undefined) schedule();
  });
  observer.observe(lines);
  let notice: number | undefined;
  disposeLines = () => {
    observer.disconnect();
    arrive();
    window.clearTimeout(timer);
    window.clearTimeout(notice);
    inView = never;
    recount = undefined;
    tellViewing(null);
  };
  let previous: Thread | undefined;
  let previousHistory: Keep | undefined;
  // In the background, so that nothing else is held up. What stands above the first line scrolls with it.
  const showOlder = button("Show older messages", () => void act({ action: "older", chat: c.chat, account: c.account }, true), "older");
  const full = el("p", `Only the last ${mostLines} messages are shown.`, "older");
  let above: HTMLElement | undefined;
  const empty = el("p", "", "hint empty");
  let prior: Line[] = [];
  let drawn: Drawn[] = [];
  let drawnOn = "";
  return (view: Open, sent = false) => {
    const thread = view.current!;
    const unread = view.contacts.filter(p => !p.other && p.chat !== thread.chat && p.unread > 0);
    toggle.setAttribute("data-unread", unread.length && unread.every(p => p.request) ? "request" : String(!!unread.length));
    if (!!thread.muted !== muted) paintBell(thread);
    if (signedOut !== !!view.signedOut) bell.disabled = !!view.signedOut;
    overflow.hidden = !thread.trimmed;
    overflow.textContent = thread.trimmed ? "More messages were not kept." : "";
    const accessChanged = signedOut !== !!view.signedOut;
    signedOut = !!view.signedOut;
    details.disabled = signedOut;
    if (identity) identity.hidden = signedOut;
    if (accessChanged) paintConnection?.();
    if (signedOut) {
      window.clearTimeout(notice);
      warning.hidden = false;
      if (!previous || accessChanged) warning.textContent = "This computer is signed out. You can read here, but not write.";
    } else if (accessChanged || previous?.stopped !== thread.stopped || previous?.checkingDevice !== thread.checkingDevice ||
        previous?.codeMismatch !== thread.codeMismatch) {
      const mismatch = !!thread.codeMismatch && !thread.closedForIdentity;
      warning.textContent = thread.changed ? "" : mismatch ? "The code did not match. Sending is paused." : thread.stopped;
      if (!thread.checkingDevice) {
        window.clearTimeout(notice);
        warning.hidden = thread.changed || !thread.stopped;
        // The way back is a page further on.
        if (thread.codeMismatch && !thread.changed) warning.append(button("Contact details", showDetails));
      } else {
        warning.append(button("Check again", reload));
        // Most checks are over in a moment. Only one that lasts says so.
        if (accessChanged || !previous?.checkingDevice) {
          warning.hidden = true;
          notice = window.setTimeout(() => { warning.hidden = false; }, 3000);
        }
      }
    }
    const through = thread.readThrough;
    if (previous?.readThrough !== through || previousHistory !== view.history) {
      read.replaceChildren();
      if (!thread.request && through !== null && view.history === "until-read") {
        read.append(button(
          view.history === "until-read" ? "Mark read and delete through this line" : "Mark these messages read",
          () => void act({ action: "read", chat: thread.chat, through }),
        ));
      }
    }
    const wasWaiting = previous?.checkingDevice && document.activeElement === lines;
    updateComposer?.(thread, view.online, signedOut);
    if (wasWaiting && editor && !editor.input.disabled && document.hasFocus() &&
        document.visibilityState === "visible" && !root.querySelector("dialog[open]")) editor.input.focus();
    history.textContent = historyNames[view.history] + (thread.unread > 40 ? " · First 40 unread" : "");
    if (sent) following = true;
    else if (thread.unread > 40 && previous?.readThrough !== through) following = false;
    const older = thread.older?.length ?? 0;
    // Online, a line waits only for the one before it, so it is on its way. Its words are for when there is no connection.
    const connected = !signedOut && (view.online || !!quietReconnect);
    const all = [...thread.older ?? [], ...thread.lines].map((line): Line =>
      connected && line.state === "queued" ? { ...line, state: "sending" } : line);
    const head = thread.earlier ? showOlder : thread.earlier === false ? full : undefined;
    // After midnight "Today" is yesterday.
    const today = new Date().toDateString();
    let news = false;
    const changedLines = accessChanged || !previous || today !== drawnOn || head !== above || prior.length !== all.length ||
      all.some((line, i) => !sameLine(line, prior[i]));
    if (changedLines) {
      const top = lines.scrollTop;
      // Preserve the same visible message when lines roll off the page or older ones join it.
      const moved = !following && (head !== above || prior[0]?.id !== all[0]?.id);
      const kept = moved ? prior.find(line => all.some(x => x.id === line.id))?.id : undefined;
      // Measure at its words. The day above a line moves to another one.
      const depth = () => kept === undefined ? 0 :
        drawn.find(x => x.line.id === kept)!.node.querySelector(".words")!.getBoundingClientRect().top + lines.scrollTop;
      const before = depth();
      const pressed = document.activeElement === showOlder;
      // Where the last line stood on the screen, before a sent text left the field below smaller.
      const moving = previous && following && document.visibilityState === "visible" ? movement() : 0;
      const last = moving ? drawn.at(-1)?.node : undefined;
      const edge = last ? last.getBoundingClientRect().top - lines.clientHeight + height : 0;
      // A line that only changed its mark keeps its bubble, with a text selection and a movement on the way.
      // History loads and the first snapshot never replay the arrival.
      const known = new Map(drawn.map(x => [x.line.id, x]));
      drawn = all.map((line, i) => {
        const old = known.get(line.id);
        if (old && sameWords(old.line, line)) {
          if (!sameLine(old.line, line) || (accessChanged && line.state === "queued")) old.change(line, signedOut);
          return old;
        }
        const x = showLine(line, thread, signedOut);
        if (!line.mine) news = true;
        if (previous && following && i >= older && !old) {
          x.node.setAttribute("data-arrived","");
          // Once: a chat that was hidden and shows again must not play it again.
          x.node.onanimationend = () => x.node.removeAttribute("data-arrived");
        }
        return x;
      });
      empty.textContent = thread.codeMismatch ? "Messages are hidden until the code matches." : "No messages yet.";
      arrange(lines, [...(head ? [head] : []), ...drawn.map(x => x.node), ...(all.length ? [] : [empty])]);
      compose(drawn);
      arrive();
      position(moved && kept === undefined && thread.unread > 40 ? 0 : top + depth() - before);
      if (last?.isConnected) glide(moving, edge - last.getBoundingClientRect().top);
      // The arrow keys then read on from the same place.
      if (pressed) focusLines(lines);
      prior = all;
      above = head;
      drawnOn = today;
    } else if (sent) position(0);
    // Only a line of the other person begins the wait again, never an own one below it.
    if (news) looked = null;
    const reschedule = timer === undefined || news || (through !== null && through !== waiting) || previousHistory !== view.history;
    previous = thread;
    previousHistory = view.history;
    recount?.();
    if (reschedule) schedule();
  };
}
// Stop must reach the host even during a refresh or an outstanding send.
// A page can revoke access only. Granting it always needs the native sheet.
function conversationControls(pane: HTMLElement, inThread: boolean) {
  const panel = el("div", "", "agent-conversations");
  panel.setAttribute("role", "status");
  pane.append(panel);
  let prior = "";
  let ended: string | undefined;
  const priorRows = new Map<number, HTMLElement>();
  return (view: Open) => {
    const rows = (view.conversations ?? []).map(state => {
      const contact = view.contacts.find(c => c.account === state.account && c.chat === state.chat);
      return { ...state, name: contact ? personName(contact) : state.account };
    });
    // It belongs to the chat it happened in, not to a page opened over that chat.
    if (!inThread || !view.current || view.signedOut || rows.some(r => r.chat === view.current?.chat)) ended = undefined;
    else ended ??= view.accessEnded;
    const key = JSON.stringify([rows, ended, !!address]);
    if (prior === key) return;
    prior = key;
    const heights = new Map<number, number>();
    if (address) for (const [id, row] of priorRows) heights.set(id, row.getBoundingClientRect().height);
    priorRows.clear();
    panel.replaceChildren();
    if (ended) panel.append(el("small", ended, "agent-conversation"));
    for (const { account, chat, agent, name, paused, stopId, idle, idlePaused, pauseReason } of rows) {
      const row = el("div", "", "agent-conversation");
      priorRows.set(stopId, row);
      if (heights.has(stopId)) row.style.minHeight = heights.get(stopId) + "px";
      const info = el("div");
      info.append(el("strong", agent + " · " + name + (address ? " · Reconnecting…" : paused || idlePaused ? " · Paused" : " · Active")),
        el("small", address ? "Checking agent access." : idlePaused ? pauseReason ?? "Paused after 50 turns without you. Replies use credits. Write in the agent chat to resume or press Stop."
          : paused ?? ((idle ? "Replies while you are away, at most 50 times in a row." : "New messages wait for your next turn.") +
          " The agent can handle up to 10 messages per minute each way. Model costs may apply.")));
      const stop = el("button", paused ? "Dismiss" : "Stop", "danger");
      stop.type = "button";
      stop.disabled = !!address;
      stop.title = paused ? "Dismiss this notice" : "Stop " + agent + " in this conversation";
      stop.setAttribute("aria-label", (paused ? "Dismiss pause for " : "Stop ") + agent + " with " + name);
      stop.onclick = async () => {
        if (waitingForAddress() || !stop.isConnected || !document.hasFocus() || stop.disabled) return;
        const generation = epoch;
        stop.disabled = true;
        try {
          const reply = await api.request({ action: "stopConversation", account, chat, stopId });
          if (epoch !== generation) return;
          if (!reply.ok) message.textContent = reply.error;
          reload();
        } catch { if (epoch === generation) lock(); }
        finally { stop.disabled = false; }
      };
      row.append(info, stop, blockControl({ account, chat }));
      panel.append(row);
    }
  };
}

function render(moveFocus = false, restore?: NewForm) {
  readForm = keepDetails = undefined;
  disposeVoice?.();
  disposeVoice = undefined;
  disposeLines?.();
  disposeLines = undefined;
  editor = undefined;
  updateOpen = undefined;
  root.className = inbox.state;
  if (inbox.state === "locked") return welcome(inbox);
  if (inbox.state === "enroll") return welcome({state:"locked",mode:"new"});
  if (inbox.signedOut && choosing === "contact") choosing = verifying = false;
  const c = inbox.current;
  const pane = el("div", "", "pane");
  const inThread = !!c && !choosing;
  if (!inThread) {
    if (!keepOnline) endQuietReconnect();
  } else if (!settingsRequested) privacyNote = "";
  const newChat = !c || choosing === "new" || choosing === "settings";
  if (inThread && window.matchMedia?.("(max-width:680px)").matches) collapsed = true;
  // The list stays as it is while a seller's conversation opens.
  const kept = inThread || (!!openingSeller && !!c);
  const hideList = (kept && collapsed) || (newChat && ((!!c && !openingSeller) || !inbox.contacts.length));
  root.setAttribute("data-collapsed", String(hideList));
  root.removeAttribute("data-slide");
  root.setAttribute("data-thread",String(inThread));
  const sidebar = contacts(inbox);
  if (!inThread) {
    const nav = el("div","","small-nav");
    const toggle = tool("Conversations","panel",() => {
      const visible = root.getAttribute("data-list") === "true";
      root.setAttribute("data-list",String(!visible));
    });
    nav.append(toggle);
    pane.append(nav);
  }
  root.removeAttribute("data-list");
  root.replaceChildren(sidebar.bar, pane, sidebar.modal);
  if (!inThread) {
    const title = el("header","","chat-title");
    title.append(el("strong", choosing === "contact" ? "Contact details" : "Messages"),
      el("div","","drag-space"),tool("Lock Messages","lock",lock));
    root.append(title);
  }
  const updateConversations = conversationControls(pane, inThread);
  const restored = el("p", "Relay restored. Some messages may be missing.", "warning");
  restored.setAttribute("role", "alert");
  pane.append(restored);
  const updatePane = c && !choosing ? conversation(c, pane, sidebar, inbox.signedOut) : settings(inbox, pane, sidebar.own, restore);
  if (!newChat) {
    if (!inThread) pane.append(status, message);
    sidebar.own.hidden = true;
    sidebar.bar.append(sidebar.own);
  }
  updateOpen = (view, sent) => {
    const warning = "Could not clear the saved draft. Check your keychain and disk space.";
    if (view.draftWarning && !message.textContent) message.textContent = warning;
    else if (!view.draftWarning && message.textContent === warning) message.textContent = "";
    updateConversations(view);
    restored.hidden = !view.restored;
    if (!c) root.setAttribute("data-collapsed", String(!view.contacts.length));
    sidebar.update(view);
    updatePane(view, sent);
  };
  updateOpen(inbox);
  if (followContact()) return;
  if (moveFocus && document.hasFocus()) {
    const target = (inThread ? pane.querySelector<HTMLTextAreaElement>("textarea:enabled") : null) ??
      pane.querySelector<HTMLElement>("input, textarea:enabled, .compare button");
    if (choosing === "settings") pane.querySelector<HTMLElement>(".exit-new")?.focus({ preventScroll: true });
    else if (verifying) pane.querySelector<HTMLElement>("input")?.focus();
    else if (target) target.focus();
    else focusLines(pane.querySelector(".lines"));
  }
}
// Take the person shown before off the page at once. What is typed now must not land in their message field.
function showOpening(name: string) {
  openingSeller = name;
  choosing = "new";
  verifying = false;
  message.textContent = "";
  render();
}
function dropSeller() {
  if (!seller) return;
  seller = undefined;
  if (!openingSeller) return;
  openingSeller = "";
  choosing = false;
  render();
}
async function openSeller() {
  if (!seller || loading || !document.hasFocus()) return;
  const { name, account } = seller;
  seller = undefined;
  if (inbox.state !== "open") return;
  showOpening(name);
  const generation = epoch;
  const reply = await act({ action: "open", account: name, expected: account });
  if (generation !== epoch) return;
  openingSeller = "";
  // Not opened. The page for a new conversation says why.
  if (!reply?.ok || inbox.state !== "open" || !inbox.current) render(true);
  else followContact();
}
// Main holds the reply while the pane is hidden. Its own lock still arrives immediately.
function timeAddressRead() {
  if (!address) return;
  clearTimeout(address.timer);
  const now = performance.now();
  if (address.since !== undefined) address.left -= now - address.since;
  address.since = document.visibilityState === "hidden" ? undefined : now;
  if (address.since !== undefined) address.timer = setTimeout(() => update("lock"), address.left);
}
window.addEventListener("visibilitychange", timeAddressRead, true);
function forgetContact() {
  linkedContact = undefined;
  linkNote.remove();
}
function showLinkNote() {
  if (typeof linkedContact !== "string" || linkNote.isConnected) return;
  (root.querySelector(".setup-controls") ?? root.querySelector(".pane") ?? root).append(linkNote);
}
// This is a local edit. Only the form's normal submit handler may look up the name.
function followContact() {
  if (linkedContact === undefined || loading || openingSeller || waitingForAddress() || verifying ||
      root.querySelector("dialog[open]") || root.querySelector(".confirm-account") || root.querySelector(".request")) return false;
  const peer = linkedContact;
  if (peer === null) {
    forgetContact();
    message.textContent = "This contact link is not complete. Ask for a new one.";
    return false;
  }
  if (inbox.state === "open" && inbox.signedOut) {
    forgetContact();
    return false;
  }
  if (inbox.state !== "open" || !inbox.online || disconnected) {
    showLinkNote();
    return false;
  }
  forgetContact();
  const current = inbox.current;
  if (current && draft && !current.changed && !current.closedForIdentity && !current.request && !current.codeMismatch)
    heldDraft = { owner: inbox.account, peer: current.account, chat: current.chat, safety: current.safety, text: draft };
  keepDetails?.();
  choosing = "new";
  message.textContent = pastedContact = "";
  render(true, { owner: inbox.account, peer, history: inbox.history, expanded: false });
  // The name stands at the front. Behind the long code the cursor would show only its end.
  root.querySelector<HTMLInputElement>(".pane input")?.setSelectionRange(0, 0);
  return true;
}
function followNotice() {
  if (!destination || loading || waitingForAddress() || inbox.state !== "open") return;
  const notice = destination;
  destination = undefined;
  if (inbox.signedOut || inbox.account !== notice.owner || inbox.blocked?.some(p => p.account === notice.account)) return;
  // A fresh list in main verifies the pair, even if this pane was detached.
  void act({action:"show",chat:notice.chat,notice});
}
function update(kind: MessagesUpdate, account?: string) {
  if (kind === "forget-contact") return forgetContact();
  if (typeof kind === "object" && "contact" in kind) {
    // A queued seller can be dropped. A lookup already in flight finishes
    // before the new field is painted, even when the lookup fails.
    dropSeller();
    waitingSend = afterRefresh = destination = undefined;
    settingsRequested = false;
    linkedContact = kind.contact;
    followContact();
    return;
  }
  if (kind === "address") {
    if (inbox.state !== "open" || inbox.signedOut || inbox.account !== account || address) return reset();
    // Discard every pending action and late IPC answer. Keep the same nodes
    // until a fresh read of this account, even if the switch returns first.
    ++epoch;
    choosingAddress = undefined;
    afterRefresh = waitingSend = seller = undefined;
    loading = refresh = settingsRequested = false;
    root.removeAttribute("aria-busy");
    checkDevice(null);
    endQuietReconnect();
    address = { left: addressTimeout, ready: false };
    timeAddressRead();
    inbox = { ...inbox, online: false };
    updateOpen?.(inbox);
    paintSwitch?.();
    return;
  }
  if (kind === "address-ready") {
    if (address) {
      address.ready = true;
      reload();
    }
    return;
  }
  if (typeof kind === "object") {
    if ("chat" in kind) {
      destination = kind;
      waitingSend = afterRefresh = seller = undefined;
      settingsRequested = false;
      followNotice();
      return;
    }
    if ("connection" in kind) {
      if (address || kind.connection !== "connecting" || (keepOnline && !kind.online)) endQuietReconnect();
      else if (connection !== "connecting" && inbox.state === "open" && inbox.online && (kind.online || (inbox.current && !choosing))) {
        // Main already has a stream for ARC. Keep the whole page steady,
        // including snapshots that arrive before ARC is online again.
        keepOnline = kind.online === true;
        quietReconnect = setTimeout(() => {
          if (keepOnline && inbox.state === "open") inbox = { ...inbox, online:false };
          endQuietReconnect();
          paintConnection?.();
          if (inbox.state === "open") updateOpen?.(inbox);
        }, 10_000);
      }
      connection = kind.connection;
      disconnected = connection === "direct" ? kind.online === false : connection !== "ready";
      clearPrivateNotice();
      if (inbox.state === "open" && disconnected && !keepOnline && inbox.online) {
        inbox = { ...inbox, online:false };
        updateOpen?.(inbox);
      }
      paintSwitch?.();
      paintConnection?.();
      followContact();
      return;
    }
    if (waitingForAddress()) return;
    seller = kind;
    if (loading && inbox.state === "open" && document.hasFocus()) showOpening(kind.name);
    return void openSeller();
  }
  if (kind === "blocked" && seller?.account === account) dropSeller();
  if (kind === "blocked" && account && inbox.state === "open") {
    if (loading) blockedDuringRequest.add(account);
    if (destination?.account === account) destination = undefined;
    for (const key of heldEdits.keys()) if (JSON.parse(key)[1] === account) heldEdits.delete(key);
    pinned.delete(account);
    archived.delete(account);
    if (heldDraft?.peer === account) heldDraft = undefined;
    const view: Open = inbox;
    const selected = view.current?.account === account;
    if (selected) {
      waitingSend = undefined;
      draft = "";
      choosing = verifying = false;
    }
    const next: Open = {
      ...view, current: selected ? null : view.current,
      contacts: view.contacts.filter(c => c.account !== account),
      conversations: view.conversations?.filter(c => c.account !== account),
    };
    inbox = next;
    if (selected) render();
    else updateOpen?.(next);
    return;
  }
  if (kind === "settings") return showAccountSettings();
  if (kind === "lock") {
    const current = inbox.state === "open" ? inbox.current : null;
    const interrupted = inbox.state !== "locked";
    // A connection loss or sleep can interrupt typing. Keep only text that
    // has never been submitted, in memory. An explicit Lock already reset it.
    const pending = current && inbox.state === "open" && draft && !editor?.input.readOnly &&
      !current.changed && !current.closedForIdentity && !current.codeMismatch && !current.request
      ? { owner: inbox.account, peer: current.account, chat: current.chat, safety: current.safety, text: draft } : heldDraft;
    const unanswered = privacyNote === wait;
    // Messages closes by itself while the computer is locked or asleep, and opens again by itself. That is no news.
    // Only a message on its way or a press without an answer leaves something to check. A waiting message stays and goes out later.
    const cut = loading === true ? pressed : undefined;
    const unsure = cut === "send" || uncertain.size || current?.lines.some(l => l.mine && (l.state === "sending" || l.state === "unsure"))
      ? "Your last message may not have been sent. Check the conversation before sending it again."
      : cut && changing.has(cut) ? "Messages closed before the answer came. Check whether it worked." : "";
    const form = readForm?.() ?? interruptedForm;
    reset(inbox.state === "locked" && inbox.mode === "saved" ? inbox : undefined);
    heldDraft = pending;
    interruptedForm = form;
    // Messages opens again by itself. The settings then show what the server has.
    if (unanswered) {
      settingsRequested = !form;
      privacyNote = unchanged;
    }
    if (interrupted && unsure && message.textContent !== signInHidden) message.textContent = unsure;
  } else if (inbox.state === "locked" && inbox.mode === "saved" && !loading) {
    void act({action:"start"},true);
  } else reload();
}
api.subscribe(update);
window.addEventListener("focus", () => seller ? void openSeller() : reload());
window.addEventListener("blur", () => {
  if (afterRefresh) dropped();
  afterRefresh = undefined;
  dropSeller();
});
window.addEventListener("pagehide", () => { forgetContact(); reset(); });
window.addEventListener("keydown", (e) => {
  if (root.querySelector("dialog[open]")) return;
  if (e.key === "Escape" && !e.isComposing && loading !== true && (choosing || verifying)) {
    e.preventDefault();
    back();
  }
  // As in a chat with an agent: a letter typed beside the message field goes into it. Shortcuts, arrows,
  // selected text and other fields keep their keys, and Space still presses a button and scrolls with the keyboard.
  const input = editor?.input, at = document.activeElement;
  if (e.key.length !== 1 || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
      !input || input === at || input.disabled || input.readOnly || at?.closest("input,textarea,select") ||
      (e.key === " " && at?.matches("button,.lines:not([data-clicked])")) || window.getSelection()?.toString()) return;
  input.focus({ preventScroll: true });
});
window.addEventListener("drop", (e) => e.preventDefault());
window.addEventListener("dragover", (e) => e.preventDefault());
root.className = "locked";
root.replaceChildren(status, message);
void act({action:"start"});
