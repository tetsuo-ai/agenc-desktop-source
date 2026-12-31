import { untilStopped } from "./agentTools.js";
import type { DesktopControl } from "../desktopControl.js";
import { messageReviewHost, type MessageGrantPolicy, type MessageReviewHost } from "./agentReview.js";
export type { MessageGrantPolicy, MessageReviewHost } from "./agentReview.js";
import { app, BrowserWindow, dialog, ipcMain, Notification, powerMonitor, session, shell as systemShell, WebContentsView } from "electron";
import { sellerForButton } from "../market/marketContacts.js";
import type { PublicContact } from "./publicContact.js";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { addressTimeout, messagesBackground, messagesTheme, type Answer } from "../../shared/messages.js";
import { clampUiZoom, usesRendererWindowControls, windowChromeCssMetrics } from "../../shared/windowChromeGeometry.js";
import { shellDocumentUrl } from "../trustedSender.js";
import { installDictation, type LocalSpeech } from "./dictation.js";
import { parseAlerts, readAlerts, saveAlerts } from "./alerts.js";
import { allowAgents, clearAgentChoice, confirmed, saveChoice } from "./preferences.js";
import { ManagedInbox } from "./managed.js";
import type { ListingMarket } from "./listing.js";
import type { Pins } from "./process.js";
import { readRelay } from "./route.js";
import { MessageConnection } from "./connection.js";
import type { ConnectionState } from "../../shared/messages.js";

const CHANNEL = "messages:request";

function isolatedSession(page: string) {
  const local = session.fromPartition("agenc-inbox", { cache: false });
  local.setPermissionCheckHandler(() => false);
  local.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  local.setDevicePermissionHandler(() => false);
  local.webRequest.onBeforeRequest((request, done) => {
    const assets = new URL("assets/", page).href;
    const asset =
      request.url.startsWith(assets) &&
      /^[A-Za-z0-9._-]+\.(js|css)$/.test(request.url.slice(assets.length)) &&
      ["script", "stylesheet"].includes(request.resourceType);
    // The app's own letters, and no other font file.
    const font = request.url.startsWith(assets) && request.resourceType === "font" &&
      /^InterVariable-[A-Za-z0-9_-]+\.woff2$/.test(request.url.slice(assets.length));
    const worklet = request.url.startsWith(assets) &&
      /^whisper-capture\.worklet-[a-zA-Z0-9_-]+\.js$/.test(request.url.slice(assets.length)) &&
      request.resourceType === "other";
    done({ cancel: !(asset || font || worklet || (request.resourceType === "mainFrame" && request.url === page)) });
  });
  return local;
}

type Area = Electron.Rectangle;
type WindowStrip = { navigation?: unknown; fullscreen?: unknown };
export function paneBounds(value: unknown, parent: BrowserWindow): Area | null {
  if (!value || typeof value !== "object") return null;
  const { x, y, width, height } = value as Area;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const zoom = parent.webContents.getZoomFactor();
  const max = parent.getContentBounds();
  const left = Math.round(x * zoom), top = Math.round(y * zoom);
  const right = Math.round((x + width) * zoom), bottom = Math.round((y + height) * zoom);
  if (left < 0 || top < 0 || right > max.width + 2 || bottom > max.height + 2 ||
      right - left < 220 || bottom - top < 180) return null;
  return { x: left, y: top, width: Math.min(max.width, right) - left, height: Math.min(max.height, bottom) - top };
}

// The view owns the private document, never the helper. Detaching preserves
// both drafts and the document's outstanding requests.
function openInbox(parent: BrowserWindow, available: () => boolean,
    connection: MessageConnection, change: (choice: boolean | "retry", current: (afterPause?: boolean) => boolean) => Promise<boolean | "unsaved">,
    reportDraft: (chat: unknown) => string | undefined,
    cancelChoice: () => void, handle: (raw: unknown, sameSender?: () => boolean) => Promise<Answer>, closed: () => void, speech?: LocalSpeech) {
  const page = pathToFileURL(join(__dirname, "../renderer/messages.html")).href;
  const local = isolatedSession(page);
  const view = new WebContentsView({
    webPreferences: {
      preload: join(__dirname, "../preload/messages.cjs"),
      session: local,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      disableDialogs: true,
    },
  });
  const wc = view.webContents;
  const shell = parent.webContents;
  wc.setWindowOpenHandler(() => ({ action: "deny" }));
  wc.on("will-navigate", (e) => e.preventDefault());
  wc.on("will-attach-webview", (e) => e.preventDefault());
  const denyDownload = (event: Electron.Event) => event.preventDefault();
  local.on("will-download", denyDownload);

  let attached = false;
  let closing = false;
  let hidden = false;
  let minimized = false;
  let generation = 0;
  let visit = 0;
  let palette = "dark";
  let loaded = false;
  let pendingSettings = false;
  let seller: PublicContact | undefined;
  let navigation = "none";
  let fullscreen = false;
  const windowButtons = usesRendererWindowControls(process.platform);
  function paintStrip() {
    const zoom = clampUiZoom(shell.getZoomFactor());
    const metrics = windowChromeCssMetrics(zoom);
    wc.send("messages:strip", {
      ...metrics, navigation, windowButtons,
      lights: process.platform === "darwin" && !fullscreen,
      // The titlebar dots are native and stay the same size at every zoom.
      lightSpace: 82 / zoom,
    });
  }
  function showSettings() {
    if (!pendingSettings || !loaded || !visible()) return;
    pendingSettings = false;
    wc.send("messages:update", "settings");
  }
  const pending = new Set<() => void>();
  const live = () => !closing && !wc.isDestroyed() && !parent.isDestroyed() && !shell.isDestroyed();
  const visible = () => live() && attached && !hidden && !minimized && available() &&
    parent.isVisible() && !parent.isMinimized();
  const inFront = () => visible() && parent.isFocused();
  const focused = () => inFront() && wc.isFocused();
  function showSeller() {
    if (!seller || !loaded || !focused()) return;
    wc.send("messages:update", { name: seller.name, account: seller.account });
    seller = undefined;
  }
  // Electron gives the keyboard of a window that comes back in front to the shell. Messages takes it back
  // when it had it before, or nothing here could be typed or confirmed until the next click.
  let typing = false;
  let left = false;
  const typingElsewhere = () => { typing = false; };
  function leave() {
    left ||= typing;
    interrupt();
  }
  function takeKeyboard() {
    if (!left || !inFront()) return;
    left = false;
    wc.focus();
  }
  function comeBack() {
    takeKeyboard();
    wakeRequests();
  }
  shell.on("focus", typingElsewhere);
  wc.on("focus", () => {
    typing = true;
    showSeller();
  });
  function wakeRequests() {
    for (const wake of pending) wake();
  }
  let blockRevision = 0;
  function update(kind: "changed" | "lock" | "address" | "address-ready" | "blocked", account?: string) {
    if (kind === "blocked") {
      if (seller?.account === account) seller = undefined;
      // A detached document may still hold both a thread and an IPC reply.
      blockRevision++;
      wakeRequests();
      microphone?.invalidate();
      if (live()) {
        try { wc.send("messages:update", kind, account); } catch { close(); }
      }
      return;
    }
    if (kind === "lock" || kind === "address") {
      seller = undefined;
      generation++;
      microphone?.invalidate();
      wakeRequests();
    }
    // A lock also clears any previously displayed private data while detached.
    if (live() && (kind !== "changed" || visible())) {
      try {
        if (kind === "address") wc.send("messages:update", kind, account);
        else wc.send("messages:update", kind);
      } catch { close(); }
    }
  }
  function showConnection(state: ConnectionState, online?: boolean) {
    if (loaded && live()) {
      try { wc.send("messages:update",{connection:state,online}); } catch { close(); }
    }
  }
  function reveal() {
    wakeRequests();
    if (visible()) {
      paintStrip();
      wc.send("messages:palette", palette);
      showSettings();
      // A restored window can be in front before it counts as visible.
      takeKeyboard();
      update("changed");
    }
  }
  const interrupt = () => microphone?.stop();
  // A native answer belongs to one uninterrupted visit, even if the
  // window is hidden and shown again before the sheet closes.
  function endVisit() {
    visit++;
    cancelChoice();
    interrupt();
  }
  const hide = () => { hidden = true; endVisit(); };
  const minimize = () => { minimized = true; endVisit(); };
  const show = () => { hidden = false; reveal(); };
  const restore = () => { minimized = false; reveal(); };
  // Native bounds are in window coordinates. Match the private document's
  // CSS scale too, including a zoom change that leaves its bounds unchanged.
  function syncZoom() {
    if (!live() || wc.mainFrame.url !== page) return;
    const zoom = shell.getZoomFactor();
    if (Number.isFinite(zoom) && zoom > 0 && Math.abs(wc.getZoomFactor() - zoom) > .0001)
      wc.setZoomFactor(zoom);
  }
  function attach(bounds: Area, colors: string, settings: boolean, strip: WindowStrip, selected?: PublicContact) {
    if (selected) seller = selected;
    const nav = strip.navigation;
    navigation = nav === "accent" || nav === "error" || nav === "show" ? nav : "none";
    fullscreen = strip.fullscreen === true;
    if (settings) pendingSettings = true;
    syncZoom();
    if (!attached || palette !== colors) view.setBackgroundColor(messagesBackground(colors));
    palette = colors;
    view.setBounds(bounds);
    // On Linux the app draws its own round window (--radius-window, with a line of 1px around it). The pane lies over its corners.
    if (process.platform === "linux") view.setBorderRadius(Math.round(15 * shell.getZoomFactor()));
    if (!attached) {
      attached = true;
      parent.contentView.addChildView(view);
      wakeRequests();
      if (visible() && wc.mainFrame.url === page) {
        showSettings();
        if (parent.isFocused()) wc.focus();
        update("changed");
      }
    }
    if (visible()) { paintStrip(); wc.send("messages:palette", palette); }
    showSettings();
    showSeller();
  }
  function detach() {
    seller = undefined;
    pendingSettings = false;
    if (!attached) return;
    attached = false;
    typing = left = false;
    endVisit();
    if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
  }
  function close() {
    if (closing) return;
    closing = true;
    microphone?.invalidate();
    parent.removeListener("blur", leave);
    wakeRequests();
    detach();
    app.removeListener("before-quit", endVisit);
    parent.removeListener("closed", close);
    parent.removeListener("hide", hide);
    parent.removeListener("minimize", minimize);
    parent.removeListener("show", show);
    parent.removeListener("restore", restore);
    parent.removeListener("focus", comeBack);
    shell.removeListener("focus", typingElsewhere);
    shell.removeListener("did-start-navigation", close);
    shell.removeListener("render-process-gone", close);
    local.removeListener("will-download", denyDownload);
    if (!wc.isDestroyed()) wc.close();
    void local.clearStorageData().catch(() => {});
    closed();
  }
  wc.on("render-process-gone", close);
  wc.once("destroyed", close);
  wc.once("did-finish-load", () => {
    syncZoom();
    wc.on("did-start-navigation", close);
    loaded = true;
    if (connection.state !== "hidden") showConnection(connection.state,connection.online);
    showSettings();
    showSeller();
    if (visible()) { paintStrip(); wc.send("messages:palette", palette); }
  });
  wc.on("unresponsive", close);
  wc.on("did-fail-load", close);
  app.on("before-quit", endVisit);
  parent.once("closed", close);
  parent.on("hide", hide);
  parent.on("blur", leave);
  wc.on("blur", interrupt);
  parent.on("minimize", minimize);
  parent.on("show", show);
  parent.on("restore", restore);
  // Recheck if the native visibility flags lagged behind show or restore.
  parent.on("focus", comeBack);
  shell.once("did-start-navigation", close);
  shell.once("render-process-gone", close);
  // Scoped to this WebContents only. The app-wide shell gate stays unchanged.
  wc.ipc.handle(CHANNEL, async (event, request: unknown) => {
    const frame = event.senderFrame;
    const trusted = () =>
      live() && event.sender === wc && frame && frame === event.senderFrame && frame === wc.mainFrame && frame.url === page;
    if (!trusted()) throw new Error("Messages is locked.");
    const locked: Answer = { ok: false, error: "Messages is locked." };
    const action = (request as { action?: unknown } | null)?.action;
    // The page can lose the keyboard or be covered between the press and this call. Its Lock counts all the same.
    // The answer still waits below until the page is seen again.
    if (action !== "lock" && !visible()) return { ...locked, covered: true };
    // Asked before the page has loaded: its theme goes ahead of the answer, so nothing is drawn in another one.
    if (action === "start" && !loaded) wc.send("messages:palette", palette);
    if (action === "start" && !loaded && !connection.hidden)
      wc.send("messages:update",{connection:connection.state,online:connection.online});
    if (action !== "start" && action !== "show" && action !== "lock" && !focused())
      return { ok: false, error: "Return to Messages and try again.", unsent: true };

    // Only the focused private document can ask. Neither action takes an address from the page.
    if (action === "terms" || action === "report") {
      const url = action === "terms" ? "https://agenc.ag/terms" : reportDraft((request as { chat?: unknown }).chat);
      if (url) await systemShell.openExternal(url);
      return;
    }

    // Dispatch once. Visibility changes only wake this invocation, never
    // replay the request or send its answer to a different document.
    const started = generation;
    const revision = blockRevision;
    let result: Answer | undefined;
    let resume: (() => void) | undefined;
    const fresh = () => revision === blockRevision || (action === "block" && revision + 1 === blockRevision);
    const wake = () => {
      if (result && !fresh()) result = {ok:false, error:"Messages changed. Check the conversation again."};
      resume?.();
    };
    // A focused Send can finish across a pane switch. This capability belongs
    // to the original document and cannot be supplied in the renderer payload.
    const sameSender = () => generation === started && available() && !!trusted();
    const here = visit;
    const samePage = () => here === visit && sameSender() && visible();
    const removing = action === "delete" || action === "removeLocal";
    const native = action === "resume" || action === "reveal" || removing || action === "block" ||
      action === "checkContact" || action === "checkFirstContact" || action === "open";
    const reply = native ? handle(request, samePage) :
      action === "send" || action === "copy" ? handle(request, sameSender) : handle(request);
    void reply.catch(() => locked).then(answer => {
      if (started === generation && live() && answer.ok && fresh())
        microphone?.observe(answer.inbox);
      result = answer;
      wake();
    });
    pending.add(wake);
    try {
      while (trusted() && available()) {
        if (generation !== started) {
          // These actions close the session themselves. Only their locked
          // confirmation may cross that one lock, and only while visible.
          if ((action !== "lock" && !removing) || generation !== started + 1 || !visible()) return locked;
          if (result) return result.ok && result.inbox.state === "locked" ? result : locked;
        } else if (result && visible()) return result;
        await new Promise<void>(resolve => { resume = resolve; });
      }
      return locked;
    } finally {
      pending.delete(wake);
    }
  });
  wc.ipc.handle("messages:connection", (event, choice: unknown) => {
    const frame = event.senderFrame, started = generation;
    const current = (afterPause = false) => inFront() && (generation === started || (afterPause && generation === started + 1)) &&
      event.sender === wc && !!frame &&
      frame === event.senderFrame && frame === wc.mainFrame && frame.url === page;
    if (!current() || !wc.isFocused() || (choice !== "retry" && typeof choice !== "boolean")) return false;
    return change(choice,current);
  });
  // The isolated preload owns the physical controls. No arbitrary commands,
  // navigation targets, contact names or chat text go to the app renderer.
  wc.ipc.handle("messages:window", (event, control: unknown) => {
    if (!focused() || event.sender !== wc || !event.senderFrame ||
        event.senderFrame !== wc.mainFrame || event.senderFrame.url !== page) return;
    if (control === "show-sidebar" && navigation !== "none") {
      shell.send("agenc:messagesActivate");
    } else if (windowButtons) {
      if (control === "minimize") parent.minimize();
      if (control === "maximize") {
        if (parent.isMaximized()) parent.unmaximize();
        else parent.maximize();
      }
      if (control === "close") parent.close();
    }
  });
  const microphone = speech && installDictation(wc, page, focused, speech);
  void wc.loadURL(page).then(() => {
    if (visible() && parent.isFocused()) wc.focus();
  }).catch(close);
  return { parent, attach, detach, showConnection, takeKeyboard, attached: () => attached, visible, close, focused, update };
}

// Registration precedes creation of the shell. Keep only a number for it, and
// replay that number when the shell first loads or is recreated on macOS.
function shellBadge(getShell: () => BrowserWindow | null, focused: () => boolean) {
  const url = shellDocumentUrl(app.isPackaged, join(__dirname, "../renderer/index.html"), process.env.ELECTRON_RENDERER_URL);
  const file = join(app.getPath("userData"), "messages-alerts.json");
  let preferences = readAlerts(file) ?? { notifications: false, badge: false };
  let previous: number | undefined;
  let alert: Notification | undefined;
  let lastAlert = -Infinity;
  let activating = false;
  function publish() {
    const parent = getShell();
    if (!parent || parent.isDestroyed() || parent.webContents.isDestroyed()) return;
    try {
      const shell = parent.webContents;
      if (shell.mainFrame.url.split("#", 1)[0] !== url.split("#", 1)[0]) return;
      shell.send("agenc:messagesCount", preferences.badge ? Math.min(999, previous ?? 0) : 0);
      if (activating) {
        activating = false;
        shell.send("agenc:messagesActivate");
      }
    } catch {
      // The shell can go away while the helper remains connected.
    }
  }
  function created(_event: Electron.Event, window: BrowserWindow) {
    window.webContents.once("did-finish-load", publish);
  }
  app.on("browser-window-created", created);
  app.on("browser-window-focus", publish);
  function dismiss() {
    const old = alert;
    alert = undefined;
    try { old?.close(); } catch { /* Optional OS service. */ }
  }
  let previousKnown = 0;
  let previousRequests = 0;
  let lastRequest = -Infinity;
  function set(n: number, quiet = 0, requests = 0) {
    const known = Math.max(0, n - quiet - requests);
    const increased = previous !== undefined && n > previous;
    const contact = known > previousKnown;
    const request = requests > previousRequests;
    previousKnown = known;
    previousRequests = requests;
    previous = n;
    publish();
    if (!n) dismiss();
    if (increased && Date.now() - lastAlert >= 15_000 &&
        (contact || (request && Date.now() - lastRequest >= 60_000))) {
      if (show("New private message") && request) lastRequest = Date.now();
    }
  }
  function show(body: string) {
    if (!preferences.notifications || focused()) return;
    try {
      if (!Notification.isSupported()) return;
      dismiss();
      const notice = new Notification({ title: "AgenC Messages", body, silent: true });
      alert = notice;
      notice.on("click", () => {
        if (alert !== notice) return;
        activating = true;
        const parent = getShell();
        if (!parent || parent.isDestroyed()) {
          app.emit("activate");
          return;
        }
        if (parent.isMinimized()) parent.restore();
        parent.show();
        parent.focus();
        publish();
      });
      notice.show();
      lastAlert = Date.now();
      return true;
    } catch {
      // System notifications must not affect a completed request.
    }
  }
  function clear() {
    activating = false;
    previous = undefined;
    lastAlert = -Infinity;
    dismiss();
    publish();
  }
  function dispose() {
    app.removeListener("browser-window-created", created);
    app.removeListener("browser-window-focus", publish);
    clear();
  }
  function alerts(raw?: unknown) {
    if (raw === undefined) return preferences;
    const next = parseAlerts(raw);
    if (!next || !saveAlerts(file, next)) return null;
    preferences = next;
    if (!next.notifications) dismiss();
    publish();
    return next;
  }
  return { set, clear, dispose, alerts, finished: () => show("An agent conversation has ended or paused.") };
}

declare const __MESSAGES_RELEASE__: boolean;
let quit: ((on: boolean) => void) | undefined;
/** A quit can wait hours for a paid job, behind hidden windows (paidJobQuit.ts). Until the app opens again, Messages rests as in sleep. */
export const messagesQuit = (on: boolean) => quit?.(on);

export function registerMessages(pins: Pins, getShell: () => BrowserWindow | null, speech?: LocalSpeech,
    control?: Pick<DesktopControl, "ui">, policy?: MessageGrantPolicy, market?: ListingMarket): MessageReviewHost | undefined {
  if (![pins.arc, pins.descriptor].every((pin) => /^[a-f0-9]{64}$/.test(pin))) {
    ipcMain.handle("agenc:messagesOpen", () => false);
    return;
  }
  const folder = typeof __MESSAGES_RELEASE__ !== "undefined" && __MESSAGES_RELEASE__
    ? "agenc-messages" : "app.asar.unpacked/out/main/messages-assets";
  const path = app.isPackaged
    ? join(process.resourcesPath, folder)
    : join(__dirname, "messages-assets");
  const userData = app.getPath("userData");
  const relay = readRelay(path,pins.descriptor);
  const home = join(userData, "private-messages", relay.previous ?? pins.descriptor);
  let pane: ReturnType<typeof openInbox> | undefined;
  let disposed = false;
  const paused = new Set<"sleep" | "screen" | "quit">();
  let manual = false;
  let generation = 0;
  let refresh: NodeJS.Timeout | undefined;
  let reconnect: NodeJS.Timeout | undefined;
  let delay = 1_000;
  let lastAttempt = -Infinity;
  let counting: Promise<boolean> | undefined;
  let blockRevision = 0;
  let changed = false;
  const available = () => !disposed && !paused.size;
  const focused = () => pane?.focused() ?? false;
  const badge = shellBadge(getShell, focused);
  const connection = MessageConnection.bundled(userData,relay.onion,(state,online)=>pane?.showConnection(state,online),()=>{
    host.pause();
    queueMicrotask(()=>void resume());
  }, { waits: ()=>host.privateConnection && !host.deletingAccount, idle: ()=>host.idle,
    dial: ()=>void host.dial(), ask: ()=>host.ask() });
  const host = new ManagedInbox({
    home, path, pins, previous:relay.previous, relay:relay.text,
    directAllowed: ()=>connection.directAllowed(), ended: ()=>connection.stop(true),
    route: form=>connection.route(form), transport: ()=>connection.transport,
    report: state => {
      if (state === "signedOut" && address) return failAddress();
      connection.report(state);
    },
    unanswered: ()=>connection.unanswered(),
  }, onEvent, focused);
  let addressQuestion: AbortController | undefined;
  let changing = false, retrying = false, form = false;
  let address: { account: string; timer: NodeJS.Timeout; ready: boolean } | undefined;
  let pausingAccount: string | undefined;
  // Only the synchronous lock emitted by this pause can keep the drawing.
  // Never mark a later lock while waiting for the old process to exit.
  function pauseForAddress(drain = false) {
    pausingAccount = host.openAccount;
    try { return host.pause(drain); }
    finally { pausingAccount = undefined; }
  }
  function failAddress() {
    if (!address) return;
    manual = true;
    cancelChoice();
    invalidate();
    host.cancelResume();
    connection.stop();
  }
  function cancelChoice() {
    addressQuestion?.abort();
  }
  async function change(choice: boolean | "retry", current: (afterPause?: boolean) => boolean) {
    if (!current() || host.signedOut) return false;
    if (choice === true) cancelChoice();
    if (choice === connection.hidden) return true;
    if (changing || address || addressQuestion || retrying || (!choice && host.deletingAccount)) return false;
    if (choice === "retry") {
      if (!connection.hidden || connection.state === "hidden" || host.deletingAccount) return false;
      retrying = true;
      try {
        const route = await connection.retry();
        if (route && available() && !manual) {
          await host.retryPrivate(route);
          void resume();
        }
        return true;
      } catch { return false; }
      finally { retrying = false; }
    }
    try {
      if (!choice) {
        const parent = getShell();
        if (!parent || !current()) return false;
        const {signal} = addressQuestion = new AbortController();
        const cancelled = new Promise<null>(resolve=>signal.addEventListener("abort",()=>resolve(null),{once:true}));
        const decision = await Promise.race([
          cancelled,
          dialog.showMessageBox(parent,{
            type:"question", buttons:["Cancel","Show it"], defaultId:0, cancelId:0, noLink:true, signal,
            message:"Show your internet address to the chat server?",
            detail:"Messages will connect directly on this computer, including when it sends waiting messages.",
          }),
        ]);
        if (decision?.response !== 1) return false;
        for (let i=0; i<40 && !signal.aborted && !current(); i++) await new Promise(resolve=>setTimeout(resolve,40));
        if (signal.aborted || !current() || host.signedOut || host.deletingAccount) return false;
        changing = true;
        const timeout = setTimeout(cancelChoice,3000);
        try { await Promise.race([pauseForAddress(true),cancelled]); }
        finally { clearTimeout(timeout); }
        // Pausing locks the view. Keep the decision tied to its window
        // through that lock, including the wait for the old helper to exit.
        if (signal.aborted || !available() || parent !== getShell() || !current(true)) return false;
      } else {
        changing = true;
        // Abort ARC and persist Hide in this turn, even during deletion.
        // A crash while waiting for an exit must not restore direct access.
        pauseForAddress();
      }
      try { connection.save(choice); } catch { return "unsaved" as const; }
      if (form && choice && available()) void connection.route(true).catch(()=>{});
      return true;
    } catch { return false; }
    finally {
      addressQuestion = undefined;
      if (changing) {
        changing = false;
        void resume();
      }
    }
  }
  let selection: PublicContact | undefined;
  const agentFile = join(userData, "messages-agents");
  const observers = new Set<() => void>();
  let agents = confirmed(agentFile, allowAgents);
  let question: AbortController | undefined;
  function setAgents(on: boolean) {
    if (agents === on) return;
    agents = on;
    if (!on) review?.disable();
    for (const notify of observers) {
      try { notify(); } catch { observers.delete(notify); }
    }
  }
  function agentsEnabled(): boolean {
    if (agents && !confirmed(agentFile, allowAgents)) setAgents(false);
    return agents && !disposed;
  }
  const review = control && messageReviewHost(getShell, control, host,
    granted => agentsEnabled() && available() && !manual && (!!granted || !pane?.attached()), policy,
    () => { if (available() && !manual) badge.finished(); }, agentsEnabled);
  if (review) review.onChange = notify => {
    observers.add(notify);
    return () => observers.delete(notify);
  };

  // The page reads only while it is on the screen. Once the same account is open again, nothing is late while the
  // person is somewhere else: the change is over, and the page reads when they come back.
  function limitAddress() {
    let left = addressTimeout;
    return setInterval(() => {
      if (address?.ready && pane && !pane.visible()) {
        clearInterval(address.timer);
        address = undefined;
        void resume();
      } else if ((left -= 1_000) <= 0) failAddress();
    }, 1_000);
  }
  function invalidate(account?: string) {
    clearInterval(address?.timer);
    address = account ? { account, ready: false, timer: limitAddress() } : undefined;
    question?.abort();
    selection = undefined;
    generation++;
    clearTimeout(refresh);
    clearTimeout(reconnect);
    refresh = reconnect = undefined;
    counting = undefined;
    changed = false;
    badge.clear();
    pane?.update(account ? "address" : "lock", account);
  }
  function retry() {
    if (!available() || manual || changing || reconnect) return;
    // A flapping helper can return a good count and immediately exit again.
    if (Date.now() - lastAttempt >= 90_000) delay = 1_000;
    reconnect = setTimeout(() => {
      reconnect = undefined;
      lastAttempt = Date.now();
      void resume(true);
    }, delay);
    delay = Math.min(60_000, delay * 2);
  }
  async function resume(retrying = false) {
    if (!available() || changing) return;
    // The window can be back in front before the computer says that it is awake.
    pane?.takeKeyboard();
    if (manual) return host.stayLocked();
    const started = generation;
    try {
      await host.resume(address?.account);
      if (started !== generation) return;
      if (address) {
        if (host.openAccount !== address.account) return failAddress();
        address.ready = true;
        pane?.update("address-ready");
        return;
      }
      const connected = await (counting ??= count());
      if (started !== generation) return;
      if (connected) pane?.update("changed");
      else if (retrying) retry();
    } catch {
      if (started === generation) address ? failAddress() : retry();
    }
  }
  // Background reads never ask for a thread or advance a read boundary.
  async function count() {
    const started = generation;
    const revision = blockRevision;
    try {
      let quiet = 0, requests = 0, total: number | undefined;
      const n = await host.count(n => { quiet += n; }, (pending, sum) => { requests = pending; total = sum; });
      if (started !== generation || revision !== blockRevision || n === null || !Number.isSafeInteger(n) || n < 0) return false;
      badge.set(total ?? n, quiet, requests);
      clearTimeout(reconnect);
      reconnect = undefined;
      return true;
    } catch {
      return false;
    } finally {
      if (started === generation) counting = undefined;
    }
  }
  function scheduleCount(notify: boolean, retryBusy = true) {
    if (!available() || manual) return;
    changed ||= notify;
    refresh ??= setTimeout(async () => {
      const started = generation;
      // An event received during a slow count must get a fresh read afterwards.
      // Keep coalescing while we wait, without starting a second helper call.
      if (counting) await counting;
      if (started !== generation) return;
      refresh = undefined;
      const update = changed;
      changed = false;
      const counted = await (counting = count());
      if (started !== generation) return;
      if (update) {
        pane?.update("changed");
        // Coalesced helper changes only. The optional trusted host receives
        // text after a checked read, never the inbox or a renderer event.
      }
      if (!counted && retryBusy) scheduleCount(false, false);
    }, 140);
  }
  function onEvent(kind: "changed" | "message" | "lock" | "blocked", account?: string) {
    if (!available() || manual) return;
    if (kind === "blocked") {
      if (selection?.account === account) selection = undefined;
      blockRevision++;
      badge.clear();
      pane?.update(kind, account);
      return scheduleCount(true);
    }
    if (kind === "message") {
      // The pane coalesces events during its read and reconciles by line ID.
      pane?.update("changed");
      return scheduleCount(false);
    }
    if (kind === "changed") return scheduleCount(true);
    if (address) return failAddress();
    invalidate(pausingAccount);
    retry();
  }
  async function handle(request: unknown, sameSender?: () => boolean) {
    const action = (request as { action?: unknown } | null)?.action;
    const locking = action === "lock";
    if (!locking && (changing || (address && (!address.ready || action !== "show")))) return {ok:false as const,error:"Messages is reconnecting."};
    if (locking) {
      cancelChoice();
      manual = true;
      // Resume may still be waiting for an old read to finish. Its abort
      // must leave a manual lock that can be opened by the next Unlock.
      if (address) host.stayLocked();
      invalidate();
    }
    const started = generation;
    const result = await (sameSender ? host.handle(request, sameSender) : host.handle(request));
    if (started === generation && address) {
      if (!result.ok || result.inbox.state !== "open" || result.inbox.signedOut || result.inbox.account !== address.account) {
        failAddress();
        return {ok:false as const,error:"Messages is locked."};
      }
      clearInterval(address.timer);
      address = undefined;
    }
    if (result.ok) form = result.inbox.state === "locked" && ["new","retry","recover"].includes(result.inbox.mode ?? "");
    const removing = action === "delete" || action === "removeLocal";
    if (locking || (removing && form)) connection.stop();
    if (removing && generation === started + 1 && result.ok &&
        result.inbox.state === "locked" && result.inbox.mode === "new") {
      // The helper's lock scheduled a reconnect. The deleted account is gone.
      clearTimeout(reconnect);
      reconnect = undefined;
    }
    if (!locking && started === generation && result.ok && result.inbox.state === "open") {
      manual = false;
      scheduleCount(false);
    }
    return result;
  }

  function pause(reason: "sleep" | "screen" | "quit") {
    const active = available();
    cancelChoice();
    paused.add(reason);
    if (!active) return;
    invalidate();
    host.pause();
    connection.stop();
  }
  const suspend = () => pause("sleep");
  const lockScreen = () => pause("screen");
  const wake = () => { paused.delete("sleep"); void resume(); };
  const unlockScreen = () => { paused.delete("screen"); void resume(); };
  quit = on => {
    host.quitting(on);
    if (on) return pause("quit");
    paused.delete("quit");
    void resume();
  };
  powerMonitor.on("suspend", suspend);
  powerMonitor.on("lock-screen", lockScreen);
  powerMonitor.on("resume", wake);
  powerMonitor.on("unlock-screen", unlockScreen);
  function dispose() {
    clearInterval(address?.timer);
    app.removeListener("before-quit", failAddress);
    disposed = true;
    quit = undefined;
    cancelChoice();
    question?.abort();
    observers.clear();
    generation++;
    clearTimeout(refresh);
    clearTimeout(reconnect);
    powerMonitor.removeListener("suspend", suspend);
    powerMonitor.removeListener("lock-screen", lockScreen);
    powerMonitor.removeListener("resume", wake);
    powerMonitor.removeListener("unlock-screen", unlockScreen);
    app.removeListener("will-quit", dispose);
    app.removeListener("quit", dispose);
    pane?.close();
    badge.dispose();
    host.dispose();
    connection.stop();
  }
  app.on("before-quit", failAddress);
  app.once("will-quit", dispose);
  app.once("quit", dispose); // app.exit skips will-quit.
  ipcMain.handle("agenc:messagesOpen", (event, box: unknown, create: boolean, theme: unknown, settings?: unknown) => {
    const parent = getShell();
    if (disposed || !parent || parent.isDestroyed() || event.sender !== parent.webContents || event.sender.isDestroyed() ||
        event.senderFrame !== event.sender.mainFrame) return false;
    if (pane && pane.parent !== parent) pane.close();
    if (box === null) {
      selection = undefined;
      pane?.detach();
      return true;
    }
    const bounds = paneBounds(box, parent);
    if (!bounds) {
      pane?.detach();
      return false;
    }
    if (!pane?.attached() && create !== true) return false;
    if (create === true && (!available() || !parent.isFocused() || !parent.isVisible() || parent.isMinimized())) return false;
    const colors = messagesTheme(theme);
    pane ??= openInbox(parent, () => available() && parent === getShell(), connection, change,
      chat => host.reportDraft(chat), cancelChoice, handle, () => { pane = undefined; }, speech);
    pane.attach(bounds, colors, create === true && settings === true, box as WindowStrip, selection);
    selection = undefined;
    return true;
  });
  // Same trusted window as the sidebar.
  const shellUrl = shellDocumentUrl(app.isPackaged, join(__dirname, "../renderer/index.html"), process.env.ELECTRON_RENDERER_URL);
  ipcMain.handle("agenc:messagesBlock", (event, id: unknown) => {
    const parent = getShell();
    if (!available() || manual || !parent || parent.isDestroyed() || !parent.isFocused() ||
        !parent.isVisible() || parent.isMinimized() || event.sender !== parent.webContents ||
        event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== parent.webContents.mainFrame ||
        event.senderFrame.url.split("#",1)[0] !== shellUrl.split("#",1)[0] || typeof id !== "string") return false;
    return host.blockFromChat(id, parent);
  });
  // Only an opaque selection can come from the shell. Keep the account, block
  // status and helper errors in main or in the isolated view.
  let checking = false;
  ipcMain.handle("agenc:messageSeller", async (event, token: unknown) => {
    const parent = getShell();
    const frame = event.senderFrame;
    const turn = generation, revision = blockRevision;
    const current = () => available() && turn === generation && revision === blockRevision && parent && parent === getShell() && !parent.isDestroyed() &&
      event.sender === parent.webContents && !event.sender.isDestroyed() && frame && frame === parent.webContents.mainFrame &&
      frame.url.split("#", 1)[0] === shellUrl.split("#", 1)[0] && parent.isFocused() && parent.isVisible() &&
      !parent.isMinimized() && !pane?.attached();
    if (!parent || checking || !current()) return;
    checking = true;
    try {
      const seller = await sellerForButton(token);
      if (!current()) return;
      const answer = seller ? await host.checkSeller(seller) : "Search again to see the current Messages name.";
      if (!current()) return;
      if (answer !== "ready" && answer !== "setup") {
        await dialog.showMessageBox(parent, { type: "info", title: "Messages", message: answer, buttons: ["OK"] });
        return;
      }
      selection = answer === "ready" ? seller : undefined;
      parent.webContents.send("agenc:messagesActivate");
    } finally { checking = false; }
  });
  ipcMain.handle("agenc:messagesAgents", async (event, choice?: unknown) => {
    const parent = getShell(), frame = event.senderFrame;
    const trusted = () => available() && !!parent && parent === getShell() && !parent.isDestroyed() &&
      event.sender === parent.webContents && !event.sender.isDestroyed() && !!frame && frame === event.sender.mainFrame &&
      frame.url.split("#", 1)[0] === shellUrl.split("#", 1)[0];
    const focused = () => trusted() && !pane?.attached() && parent!.isVisible() && !parent!.isMinimized() && parent!.isFocused();
    if (!parent || !trusted()) return null;
    if (choice === undefined) return agentsEnabled();
    if (typeof choice !== "boolean" || !focused()) return null;
    if (!choice) {
      // Revoke first, including any question still awaiting a reply.
      question?.abort();
      setAgents(false);
      try { clearAgentChoice(agentFile); return false; }
      catch { return null; }
    }
    if (question || agentsEnabled()) return agents;
    question = new AbortController();
    try {
      const decision = await untilStopped(question.signal, dialog.showMessageBox(parent, {
        type: "question", buttons: ["Cancel", "Allow"], defaultId: 0, cancelId: 0, noLink: true, signal: question.signal,
        message: "Let agents use Messages?",
        detail: "Agents can then read and write in the chats you allow. The company behind an agent's AI model sees what the agent reads.",
      }));
      // The window gets its focus back a moment after the question closes.
      for (let i = 0; i < 40 && decision.response === 1 && !question.signal.aborted && trusted() && !focused(); i++)
        await new Promise(resolve => setTimeout(resolve, 40));
      if (decision.response !== 1 || question.signal.aborted || !focused()) return false;
      try { saveChoice(agentFile, allowAgents); }
      catch {
        // A failed directory flush can leave the renamed permission in place.
        clearAgentChoice(agentFile);
        return null;
      }
      setAgents(confirmed(agentFile, allowAgents));
      return agents;
    } catch { return null; }
    finally { question = undefined; }
  });
  ipcMain.handle("agenc:messagesCopyContact", event => {
    const parent = getShell(), frame = event.senderFrame;
    const focused = () => available() && !!parent && parent === getShell() && !parent.isDestroyed() &&
      event.sender === parent.webContents && !event.sender.isDestroyed() && !!frame && frame === event.sender.mainFrame &&
      frame.url.split("#", 1)[0] === shellUrl.split("#", 1)[0] && !pane?.attached() &&
      parent.isVisible() && !parent.isMinimized() && parent.isFocused();
    return focused() ? host.copyContact(focused) : "Return to Settings.";
  });
  // Same trusted window as the sidebar. Only alert preferences cross here.
  ipcMain.handle("agenc:messagesAlerts", (event, raw?: unknown) => {
    const parent = getShell();
    if (!available() || !parent || parent.isDestroyed() || event.sender !== parent.webContents ||
        event.sender.isDestroyed() || !event.senderFrame || event.senderFrame !== parent.webContents.mainFrame ||
        event.senderFrame.url.split("#",1)[0] !== shellUrl.split("#",1)[0]) return null;
    if (raw !== undefined && (!parent.isVisible() || parent.isMinimized() || !parent.isFocused())) return null;
    return badge.alerts(raw);
  });
  if (market) {
    const channel = "agenc:messagesListing";
    let watching: Electron.WebFrameMain | null = null;
    const listing = host.bindListing(market, view => {
      const parent = getShell();
      if (!watching || !parent || parent.isDestroyed() || parent.webContents.isDestroyed() ||
          watching !== parent.webContents.mainFrame || watching.url.split("#", 1)[0] !== shellUrl.split("#", 1)[0]) return;
      try { watching.send(channel, view); } catch { watching = null; }
    });
    ipcMain.handle(channel, (event, key?: unknown) => {
      const parent = getShell(), frame = event.senderFrame;
      const trusted = () => available() && !!parent && parent === getShell() && !parent.isDestroyed() &&
        parent.webContents === event.sender && !event.sender.isDestroyed() && !!frame && frame === event.sender.mainFrame &&
        frame.url.split("#", 1)[0] === shellUrl.split("#", 1)[0];
      if (!parent || !trusted()) throw Error("Open Settings in AgenC Desktop.");
      if (key === undefined) {
        watching = frame;
        return listing.read();
      }
      const focused = () => trusted() && frame === watching && !pane?.attached() && parent.isVisible() &&
        !parent.isMinimized() && parent.isFocused() && event.sender.isFocused() && BrowserWindow.getFocusedWindow() === parent;
      if (!focused()) throw Error("Return to Settings.");
      return listing.press(key, parent, focused);
    });
  }
  void resume();
  return review;
}
