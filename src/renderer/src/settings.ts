/**
 * App preferences, persisted in localStorage. These are presentation and
 * session-default choices owned by the desktop app: provider/model
 * defaults ultimately resolve in the daemon (its config.toml default is
 * the hosted grok route), so an empty provider/model here means "use the
 * daemon default".
 */

import { ownValue } from "../../shared/ownValue.js";
import { cleanPersonName } from "../../shared/personName.js";
import { isOutsideAgentId, isRetiredAgent, type OutsideAgentId } from "../../shared/outsideAgents.js";
import { isRetiredProvider } from "../../shared/retiredProviders.js";

import { applyInterfaceColors, resolveInterfaceColors, type InterfaceColorsId } from "./interfaceColors.js";
import { isModelUnavailable } from "./modelCatalog.js";
import { resolveCaretStyle, type CaretStyle } from "./caretStyle.js";
import { DEFAULT_GOAL_MAX_COST_USD, DEFAULT_GOAL_MAX_HOURS } from "./goalBounds.js";
import { sanitizeProviderSpendWarnings } from "./providerSpend.js";
import type { PermissionMode } from "../../shared/types.js";
import {
  clampUiZoom,
  windowChromeCssMetrics,
} from "../../shared/windowChromeGeometry.js";

export interface AppSettings {
  /**
   * The name the person gives in Settings > Profile, told to the AI with a new
   * chat's first message. Empty by default, and then nothing is sent.
   */
  readonly personName: string;
  /** Working directory used by quick start and prefilled in the dialog. */
  readonly defaultCwd: string;
  /** Whether the welcome composer files the next session under Projects. */
  readonly defaultProjectMode: "project" | "none";
  /** An outside agent uses the provider and model from its own settings. */
  readonly defaultAgent: "agenc" | OutsideAgentId;
  /** Empty = use Core’s configured provider if it is available. */
  readonly defaultProvider: string;
  /** Empty = provider default model. */
  readonly defaultModel: string;
  readonly defaultPermissionMode: PermissionMode;
  /** Prompt/tool profile for new conversations only. */
  readonly defaultLightMode: boolean;
  /** Typing on the welcome screen starts a session with the defaults. */
  readonly quickStart: boolean;
  /** Frosted-glass surfaces vs the flat white/gray theme. */
  readonly glassTheme: boolean;
  /** Coordinated sidebar and chat surfaces, independent of the glass backdrop. */
  readonly interfaceColors: InterfaceColorsId;
  /** Color scheme: follow the OS, or force light/dark. */
  readonly appTheme: "system" | "light" | "dark";
  /** Interface size in px (14 = 100% zoom). */
  readonly uiFontSize: number;
  /** The animated insertion cursor in chat composers. */
  readonly caretStyle: CaretStyle;
  /** Width of the chat reading column. */
  readonly chatWidth: ChatWidth;
  /** Line height of chat prose. */
  readonly lineSpacing: LineSpacing;
  /** Code font size in px for code blocks, tool output and diffs. */
  readonly codeFontSize: number;
  /** Wrap long code lines instead of horizontal scrolling. */
  readonly codeWrap: boolean;
  /** Line numbers in markdown code blocks. */
  readonly codeLineNumbers: boolean;
  /** Ambient backdrop palette (aurora | ocean | sunset | forest | mono). */
  readonly palette: PaletteId;
  /** Desktop notification when a turn finishes or a tool needs approval
   *  while the window is in the background. */
  readonly notifications: boolean;
  readonly linkPreviews: boolean;
  /** Opt-in dollar amounts in Goal views; absent keys migrate existing users to off. */
  readonly showCostInGoals: boolean;
  /** Electron accelerator for the New Session menu action. */
  readonly modifiedSend: boolean;
  readonly shortcutNewSession: string;
  /** Electron accelerator for the daemon Reconnect menu action. */
  readonly shortcutReconnect: string;
  /** Opens the searchable model/provider picker from anywhere. */
  readonly shortcutModelPicker: string;
  /**
   * The models the composer chip offers, per provider. A provider can
   * serve dozens; the chip is for the handful actually switched between
   * day to day, so it holds at most PINNED_MODEL_LIMIT and the picker
   * dialog is where the choice is made. Empty/absent = the catalog's
   * first few, newest first.
   */
  readonly pinnedModels: Readonly<Record<string, readonly string[]>>;
  /** Opt-in local monthly recorded-spend warnings in USD, not provider billing limits. */
  readonly providerSpendWarnings: Readonly<Record<string, number>>;
  /** Spend cap carried by a goal started from the app; 0 removes the cap. */
  readonly goalMaxCostUsd: number;
  /** Wall-clock limit carried by a goal started from the app; 0 removes it. */
  readonly goalMaxHours: number;
}

/** A project-mode welcome session must use an explicit, usable folder.
 *  `null` means the project choice is still unset; no-project mode resolves
 *  its managed scratch directory separately. */
export function configuredProjectCwd(
  mode: AppSettings["defaultProjectMode"],
  cwd: string,
  homeDir: string,
): string | null {
  if (mode !== "project") return null;
  const chosen = cwd.trim();
  const home = homeDir.trim();
  if (chosen.length === 0) return null;
  const comparable = (value: string): string => {
    const withoutTrailingSeparators =
      value.length > 1 ? value.replace(/[\\/]+$/, "") : value;
    return /^[A-Za-z]:[\\/]/.test(withoutTrailingSeparators)
      ? withoutTrailingSeparators.toLocaleLowerCase()
      : withoutTrailingSeparators;
  };
  return home.length === 0 || comparable(chosen) !== comparable(home)
    ? chosen
    : null;
}

/** How many models the composer chip lists for one provider. */
export const PINNED_MODEL_LIMIT = 7;

export const DEFAULT_SHORTCUT_NEW_SESSION = "CommandOrControl+N";
export const DEFAULT_SHORTCUT_RECONNECT = "CommandOrControl+R";
export const DEFAULT_SHORTCUT_MODEL_PICKER = "CommandOrControl+M";

export const CHAT_WIDTHS = [
  { value: "narrow", label: "Narrow" },
  { value: "default", label: "Default" },
  { value: "wide", label: "Wide" },
  { value: "full", label: "Full" },
] as const;
export type ChatWidth = typeof CHAT_WIDTHS[number]["value"];
export function resolveChatWidth(value: unknown): ChatWidth {
  return CHAT_WIDTHS.find((width) => width.value === value)?.value ?? "default";
}

export const LINE_SPACINGS = [
  { value: "compact", label: "Compact" },
  { value: "default", label: "Default" },
  { value: "relaxed", label: "Relaxed" },
] as const;
export type LineSpacing = typeof LINE_SPACINGS[number]["value"];
export function resolveLineSpacing(value: unknown): LineSpacing {
  return LINE_SPACINGS.find((spacing) => spacing.value === value)?.value ?? "default";
}

export type PaletteId = "aurora" | "ocean" | "sunset" | "forest" | "mono";

export const PALETTES: readonly { readonly id: PaletteId; readonly label: string }[] = [
  { id: "aurora", label: "Aurora" },
  { id: "ocean", label: "Ocean" },
  { id: "sunset", label: "Sunset" },
  { id: "forest", label: "Forest" },
  { id: "mono", label: "Mono" },
];

const KEYS = {
  personName: "agenc-desktop:person-name",
  defaultCwd: "agenc-desktop:last-cwd",
  defaultProjectMode: "agenc-desktop:default-project-mode",
  defaultAgent: "agenc-desktop:default-agent",
  defaultProvider: "agenc-desktop:last-provider",
  defaultModel: "agenc-desktop:default-model",
  defaultPermissionMode: "agenc-desktop:default-permission-mode",
  // A new key: the old one was written as off on every settings save, so
  // it cannot tell an explicit choice from the old off-by-default.
  defaultLightMode: "agenc-desktop:light-mode-default",
  quickStart: "agenc-desktop:quick-start",
  glassTheme: "agenc-desktop:theme-glass",
  interfaceColors: "agenc-desktop:interface-colors",
  darkMode: "agenc-desktop:theme-dark",
  appTheme: "agenc-desktop:app-theme",
  uiFontSize: "agenc-desktop:ui-font-size",
  caretStyle: "agenc-desktop:caret-style",
  chatWidth: "agenc-desktop:chat-width",
  lineSpacing: "agenc-desktop:line-spacing",
  codeFontSize: "agenc-desktop:code-font-size",
  codeWrap: "agenc-desktop:code-wrap",
  codeLineNumbers: "agenc-desktop:code-linenos",
  palette: "agenc-desktop:palette",
  notifications: "agenc-desktop:notifications",
  // Link previews fetch whatever host an answer names, so they are off until
  // the person turns them on. A new key: every save wrote the old one, so its
  // "1" was the old default and not a choice.
  linkPreviews: "agenc-desktop:link-previews-on",
  showCostInGoals: "agenc-desktop:show-cost-in-goals",
  modifiedSend: "agenc-desktop:modified-send",
  shortcutNewSession: "agenc-desktop:shortcut-new-session",
  shortcutReconnect: "agenc-desktop:shortcut-reconnect",
  shortcutModelPicker: "agenc-desktop:shortcut-model-picker",
  pinnedModels: "agenc-desktop:pinned-models",
  providerSpendWarnings: "agenc-desktop:provider-spend-warnings",
  goalMaxCostUsd: "agenc-desktop:goal-max-cost-usd",
  goalMaxHours: "agenc-desktop:goal-max-hours",
} as const;

const PERMISSION_MODES: readonly PermissionMode[] = [
  "default",
  "plan",
  "acceptEdits",
  "bypassPermissions",
];

/**
 * Core has no sandbox on Windows yet, so every mode except bypass refuses to
 * start a session there ("sandbox_required_unavailable"). Windows therefore
 * defaults to bypass and keeps it even when an older stored choice says
 * otherwise; the composer's mode picker offers only that mode there.
 */
export function effectivePermissionMode(
  stored: string | null,
  platform: string = window.agenc?.platform ?? "",
): PermissionMode {
  if (platform === "win32") return "bypassPermissions";
  return stored !== null && PERMISSION_MODES.includes(stored as PermissionMode)
    ? (stored as PermissionMode)
    : "default";
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return window.localStorage.getItem(key) === value;
  } catch {
    // non-fatal: the preference just won't persist
    return false;
  }
}

const PALETTE_IDS: readonly PaletteId[] = [
  "aurora",
  "ocean",
  "sunset",
  "forest",
  "mono",
];

export function loadSettings(): AppSettings {
  const mode = read(KEYS.defaultPermissionMode) as PermissionMode | null;
  const palette = read(KEYS.palette) as PaletteId | null;
  const storedInterfaceColors = read(KEYS.interfaceColors);
  const interfaceColors = resolveInterfaceColors(storedInterfaceColors);
  if (storedInterfaceColors !== null && storedInterfaceColors !== interfaceColors) {
    write(KEYS.interfaceColors, interfaceColors);
  }
  // A default picked before the catalog learned a model is unreachable
  // would keep creating sessions that answer nothing. Drop it here, not
  // just in the picker, and clear the key so it cannot come back.
  let storedProvider = read(KEYS.defaultProvider) ?? "";
  const storedModel = read(KEYS.defaultModel) ?? "";
  const storedAgent = read(KEYS.defaultAgent);
  // A default on a provider Desktop no longer offers (the AgenC account's)
  // goes back to Core's default, model and all.
  const retiredProvider = isRetiredProvider(storedProvider);
  if (retiredProvider) {
    storedProvider = "";
    write(KEYS.defaultProvider, "");
  }
  const storedModelUnavailable = retiredProvider || isModelUnavailable(
    storedModel,
    storedProvider.length > 0 ? storedProvider : null,
  );
  if (storedModelUnavailable) {
    write(KEYS.defaultModel, "");
  }
  return {
    personName: cleanPersonName(read(KEYS.personName)),
    defaultCwd: read(KEYS.defaultCwd) ?? "",
    defaultProjectMode:
      read(KEYS.defaultProjectMode) === "none" ? "none" : "project",
    defaultAgent: isOutsideAgentId(storedAgent) && !isRetiredAgent(storedAgent) ? storedAgent : "agenc",
    defaultProvider: storedProvider,
    defaultModel: storedModelUnavailable ? "" : storedModel,
    defaultPermissionMode: effectivePermissionMode(mode),
    // On unless the user turned it off; Light is the default session mode.
    defaultLightMode: read(KEYS.defaultLightMode) !== "0",
    quickStart: read(KEYS.quickStart) !== "0",
    glassTheme: read(KEYS.glassTheme) === "1",
    appTheme: readAppTheme(),
    interfaceColors,
    uiFontSize: readNumber(KEYS.uiFontSize, 13, 12, 18),
    caretStyle: resolveCaretStyle(read(KEYS.caretStyle)),
    chatWidth: resolveChatWidth(read(KEYS.chatWidth)),
    lineSpacing: resolveLineSpacing(read(KEYS.lineSpacing)),
    codeFontSize: readNumber(KEYS.codeFontSize, 12, 10, 18),
    codeWrap: read(KEYS.codeWrap) === "1",
    codeLineNumbers: read(KEYS.codeLineNumbers) === "1",
    palette:
      palette !== null && PALETTE_IDS.includes(palette) ? palette : "forest",
    notifications: read(KEYS.notifications) !== "0",
    linkPreviews: read(KEYS.linkPreviews) === "1",
    showCostInGoals: read(KEYS.showCostInGoals) === "1",
    modifiedSend: read(KEYS.modifiedSend) === "1",
    shortcutNewSession:
      read(KEYS.shortcutNewSession) ?? DEFAULT_SHORTCUT_NEW_SESSION,
    shortcutReconnect:
      read(KEYS.shortcutReconnect) ?? DEFAULT_SHORTCUT_RECONNECT,
    shortcutModelPicker:
      read(KEYS.shortcutModelPicker) ?? DEFAULT_SHORTCUT_MODEL_PICKER,
    pinnedModels: readPinnedModels(),
    providerSpendWarnings: readProviderSpendWarnings(),
    goalMaxCostUsd: readNumber(KEYS.goalMaxCostUsd, DEFAULT_GOAL_MAX_COST_USD, 0, 1000),
    goalMaxHours: readNumber(KEYS.goalMaxHours, DEFAULT_GOAL_MAX_HOURS, 0, 24),
  };
}

function readProviderSpendWarnings(): Readonly<Record<string, number>> {
  try {
    return sanitizeProviderSpendWarnings(JSON.parse(read(KEYS.providerSpendWarnings) ?? "{}"));
  } catch {
    return {};
  }
}

function readPinnedModels(): Readonly<Record<string, readonly string[]>> {
  const raw = read(KEYS.pinnedModels);
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return {};
    const out: Record<string, readonly string[]> = Object.create(null);
    for (const [provider, models] of Object.entries(parsed)) {
      if (!Array.isArray(models) || isRetiredProvider(provider)) continue;
      const ids = models
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim())
        .filter(
          (entry) =>
            entry.length > 0 && !isModelUnavailable(entry, provider),
        )
        .slice(0, PINNED_MODEL_LIMIT);
      if (ids.length > 0) out[provider] = ids;
    }
    return out;
  } catch {
    return {};
  }
}

/** False means at least one write was not confirmed; in-memory UI still works. */
export function saveSettings(settings: AppSettings): boolean {
  // Evaluate every write before checking results: a failed key must not skip
  // unrelated preferences that can still be saved.
  const saved = [
    write(KEYS.personName, cleanPersonName(settings.personName)),
    write(KEYS.defaultCwd, settings.defaultCwd),
    write(KEYS.defaultProjectMode, settings.defaultProjectMode),
    write(KEYS.defaultAgent, settings.defaultAgent),
    write(KEYS.defaultProvider, settings.defaultProvider),
    write(KEYS.defaultModel, settings.defaultModel),
    write(KEYS.defaultPermissionMode, settings.defaultPermissionMode),
    write(KEYS.defaultLightMode, settings.defaultLightMode ? "1" : "0"),
    write(KEYS.quickStart, settings.quickStart ? "1" : "0"),
    write(KEYS.glassTheme, settings.glassTheme ? "1" : "0"),
    write(KEYS.appTheme, settings.appTheme),
    write(KEYS.interfaceColors, resolveInterfaceColors(settings.interfaceColors)),
    write(KEYS.uiFontSize, String(settings.uiFontSize)),
    write(KEYS.caretStyle, resolveCaretStyle(settings.caretStyle)),
    write(KEYS.chatWidth, resolveChatWidth(settings.chatWidth)),
    write(KEYS.lineSpacing, resolveLineSpacing(settings.lineSpacing)),
    write(KEYS.codeFontSize, String(settings.codeFontSize)),
    write(KEYS.codeWrap, settings.codeWrap ? "1" : "0"),
    write(KEYS.codeLineNumbers, settings.codeLineNumbers ? "1" : "0"),
    write(KEYS.palette, settings.palette),
    write(KEYS.notifications, settings.notifications ? "1" : "0"),
    write(KEYS.linkPreviews, settings.linkPreviews ? "1" : "0"),
    write(KEYS.showCostInGoals, settings.showCostInGoals ? "1" : "0"),
    write(KEYS.modifiedSend, settings.modifiedSend ? "1" : "0"),
    write(KEYS.shortcutNewSession, settings.shortcutNewSession),
    write(KEYS.shortcutReconnect, settings.shortcutReconnect),
    write(KEYS.shortcutModelPicker, settings.shortcutModelPicker),
    write(KEYS.pinnedModels, JSON.stringify(settings.pinnedModels ?? {})),
    write(KEYS.providerSpendWarnings, JSON.stringify(sanitizeProviderSpendWarnings(settings.providerSpendWarnings))),
    write(KEYS.goalMaxCostUsd, String(settings.goalMaxCostUsd)),
    write(KEYS.goalMaxHours, String(settings.goalMaxHours)),
  ];
  return saved.every(Boolean);
}

/**
 * The models the composer chip offers for a provider: the user's pins,
 * or the catalog's newest few when they have not pinned any.
 */
export function composerModelsFor(
  settings: AppSettings,
  provider: string,
  catalog: readonly { readonly model: string }[],
): readonly string[] {
  // Pins are explicit choices and are kept as given. They were filtered
  // against the curated catalog, which silently threw away every pin on
  // a model that came from the provider's live listing — pinning one
  // looked like it did nothing.
  const pinned = (ownValue(settings.pinnedModels, provider) ?? []).slice(
    0,
    PINNED_MODEL_LIMIT,
  );
  if (pinned.length > 0) return pinned;
  return catalog.slice(0, PINNED_MODEL_LIMIT).map((entry) => entry.model);
}

/** Toggle a model's pin for a provider, capped at PINNED_MODEL_LIMIT. */
export function togglePinnedModel(
  settings: AppSettings,
  provider: string,
  model: string,
  catalog: readonly { readonly model: string }[],
): AppSettings {
  const current = ownValue(settings.pinnedModels, provider);
  // First pin starts from what the chip already shows, so pinning one
  // extra model does not silently drop the defaults it replaces.
  const base =
    current !== undefined && current.length > 0
      ? [...current]
      : [...composerModelsFor(settings, provider, catalog)];
  const at = base.indexOf(model);
  if (at >= 0) base.splice(at, 1);
  else if (base.length < PINNED_MODEL_LIMIT) base.push(model);
  else return settings;
  return {
    ...settings,
    pinnedModels: { ...(settings.pinnedModels ?? {}), [provider]: base },
  };
}

function readAppTheme(): "system" | "light" | "dark" {
  const value = read(KEYS.appTheme);
  if (value === "light" || value === "dark" || value === "system") return value;
  // Preserve the previous legacy-toggle behavior; new profiles start dark.
  const legacy = read(KEYS.darkMode);
  if (legacy === "1") return "dark";
  if (legacy === "0") return "system";
  return "dark";
}

function readNumber(key: string, fallback: number, min: number, max: number): number {
  const raw = read(key);
  /*
   * A key that was never written is not the number zero. `Number(null)` is 0,
   * and every range here happened to start above it — until a setting whose 0
   * means "no bound" arrived, and a fresh install read its default as 0, which
   * removed the bound instead of applying it.
   */
  if (raw === null || raw.trim().length === 0) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= min && value <= max
    ? value
    : fallback;
}

export function resolveDark(theme: AppSettings["appTheme"]): boolean {
  if (theme === "dark") return true;
  if (theme === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function applyTheme(
  settings: Pick<
    AppSettings,
    | "glassTheme"
    | "appTheme"
    | "palette"
    | "uiFontSize"
    | "codeFontSize"
    | "codeWrap"
    | "codeLineNumbers"
  > & Partial<Pick<AppSettings, "caretStyle" | "interfaceColors" | "chatWidth" | "lineSpacing">>,
): void {
  const root = document.documentElement;
  root.classList.toggle("theme-glass", settings.glassTheme);
  const dark = resolveDark(settings.appTheme);
  root.classList.toggle("theme-dark", dark);
  applyInterfaceColors(root, settings.interfaceColors, dark);
  root.classList.toggle("code-wrap", settings.codeWrap);
  root.classList.toggle("code-linenos", settings.codeLineNumbers);
  root.dataset.palette = settings.palette;
  root.dataset.caretStyle = resolveCaretStyle(settings.caretStyle);
  root.dataset.chatWidth = resolveChatWidth(settings.chatWidth);
  root.dataset.lineSpacing = resolveLineSpacing(settings.lineSpacing);
  // macOS renders the window's vibrancy in the system appearance, so it has
  // to be told which one the app is using or a light theme sits on a dark
  // blur.
  try {
    void window.agenc?.setNativeTheme?.(settings.appTheme);
  } catch {
    // browser preview: no native window to match
  }
  root.style.setProperty("--code-font", `${settings.codeFontSize}px`);
  // UI size maps to page zoom (14px = 100%), scaling the whole interface.
  // The native macOS traffic lights do not zoom, so counter-scale only the
  // renderer chrome geometry and keep its visual row fixed at 44px + 8px.
  const uiZoom = clampUiZoom(settings.uiFontSize / 14);
  const chrome = windowChromeCssMetrics(uiZoom);
  root.style.setProperty("--window-chrome-height", `${chrome.height}px`);
  root.style.setProperty(
    "--window-chrome-padding-top",
    `${chrome.paddingTop}px`,
  );
  try {
    void window.agenc?.setZoomFactor?.(uiZoom);
  } catch {
    // browser preview: zoom unavailable
  }
}
