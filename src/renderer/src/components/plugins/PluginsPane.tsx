import { focusPluginSettings } from "./PluginSettingsSection.js";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { PluginIcon } from "./PluginIcon.js";
import { PluginDetailView } from "./PluginDetailView.js";
import { Markdown } from "../Markdown.js";
import { spellOutHidden } from "../elicitationLink.js";
import { PluginMcpEditor } from "./PluginMcpEditor.js";
import { McpConnectionActions } from "./McpConnectionActions.js";
import { MarketTicker } from "../market/MarketTicker.js";
import { PluginTabs } from "./PluginTabs.js";
import { mcpDisplayName, pluginOperationId, pluginTrustLabel, pluginUpdateLabel } from "./pluginUiTypes.js";
import { pluginErrorMessage } from "./pluginError.js";
import "./mcp-manager.css";
import type {
  PluginScope,
  PluginUiActions,
  PluginUiApp,
  PluginUiMcp,
  PluginUiPlugin,
  PluginUiSkill,
  PluginUiSnapshot,
  SkillScope,
} from "./pluginUiTypes.js";

type BrowseTab = "plugins" | "skills";
type ManagerTab = "plugins" | "apps" | "mcps" | "skills" | "marketplace";
type PaneScreen = "browse" | "manage" | "mcp-edit";

const pluginCategories = ["Featured", "Productivity", "Creativity"] as const;
const managerTabs: readonly { readonly id: ManagerTab; readonly label: string }[] = [
  { id: "plugins", label: "Plugins" },
  { id: "apps", label: "Apps" },
  { id: "mcps", label: "MCPs" },
  { id: "skills", label: "Skills" },
  { id: "marketplace", label: "Marketplace" },
];
const browseTabs = [
  { value: "plugins", label: "Plugins" },
  { value: "skills", label: "Skills" },
] as const;
const pluginSourceTabs = [
  { value: "public", label: "Public" },
  { value: "personal", label: "Personal" },
] as const;
const skillSourceTabs = [
  { value: "personal", label: "Personal" },
  { value: "system", label: "System" },
  { value: "recommended", label: "Recommended" },
] as const;

function SearchIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
      <circle cx="8.6" cy="8.6" r="5.6" />
      <path d="m12.8 12.8 3.7 3.7" />
    </svg>
  );
}

function GearIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <circle cx="10" cy="10" r="2.9" />
      <path d="M17.5 11.75c.44-.12.66-.18.75-.29.08-.11.08-.29.08-.65V9.19c0-.36 0-.54-.08-.65-.09-.11-.31-.17-.75-.29a3.08 3.08 0 0 1-2.22-3.75c.12-.44.18-.67.12-.8-.05-.13-.21-.22-.52-.4l-1.44-.81c-.31-.18-.47-.27-.61-.25-.14.02-.29.18-.61.49a3.16 3.16 0 0 1-4.44 0c-.31-.31-.47-.47-.61-.49-.14-.02-.29.07-.61.25l-1.43.81c-.32.18-.48.27-.53.4-.06.13 0 .36.12.8a3.08 3.08 0 0 1-2.23 3.75c-.43.12-.65.18-.74.29-.09.11-.09.29-.09.65v1.62c0 .36 0 .54.09.65.09.11.31.17.74.29a3.08 3.08 0 0 1 2.23 3.75c-.12.44-.18.67-.12.8.05.13.21.22.52.4l1.44.81c.31.18.47.27.61.25.14-.02.3-.18.61-.49a3.16 3.16 0 0 1 4.45 0c.31.31.47.47.61.49.14.02.29-.07.61-.25l1.43-.81c.32-.18.48-.27.53-.4.06-.13 0-.36-.12-.8a3.08 3.08 0 0 1 2.22-3.75Z" />
    </svg>
  );
}

function RefreshIcon({ spinning }: { readonly spinning: boolean }): ReactNode {
  return (
    <svg
      className={spinning ? "plugin-spin" : ""}
      viewBox="0 0 20 20"
      width="18"
      height="18"
      aria-hidden="true"
    >
      <path d="M16.1 7.2A6.6 6.6 0 1 0 16 13M16.1 7.2V3.8M16.1 7.2h-3.4" />
    </svg>
  );
}

function MoreIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <circle cx="4" cy="10" r="1" />
      <circle cx="10" cy="10" r="1" />
      <circle cx="16" cy="10" r="1" />
    </svg>
  );
}

function PlusIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <path d="M10 4.25v11.5M4.25 10h11.5" />
    </svg>
  );
}

function ServerIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
      <rect x="3.25" y="3.25" width="13.5" height="5.25" rx="1.5" />
      <rect x="3.25" y="11.5" width="13.5" height="5.25" rx="1.5" />
      <path d="M6 5.9h.01M6 14.1h.01M9 5.9h5M9 14.1h5" />
    </svg>
  );
}

function CheckIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
      <path d="m4.25 10.3 3.55 3.55 7.95-8" />
    </svg>
  );
}

function ChevronRightIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
      <path d="m7.5 4.5 5.5 5.5-5.5 5.5" />
    </svg>
  );
}

function marketplaceIcon(name: string, source: string): PluginUiPlugin["icon"] {
  const identity = `${name} ${source}`.toLowerCase();
  if (identity.includes("openai")) return "openai";
  if (identity.includes("github")) return "github";
  return "agenc";
}

function PluginSwitch({
  checked,
  label,
  compact = false,
  disabled = false,
  onChange,
}: {
  readonly checked: boolean;
  readonly label: string;
  readonly compact?: boolean;
  readonly disabled?: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  // The compact header keeps keyboard focus while its save is pending.
  // aria-disabled plus the click guard blocks changes without blurring it.
  return (
    <button
      type="button"
      className={`plugin-switch${compact ? " plugin-switch-compact" : ""} ${checked ? "on" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={!compact && disabled}
      aria-disabled={compact && disabled ? true : undefined}
      onClick={() => { if (!disabled) onChange(!checked); }}
    >
      <span />
    </button>
  );
}

function PluginSearch({
  value,
  placeholder,
  compact = false,
  onChange,
}: {
  readonly value: string;
  readonly placeholder: string;
  readonly compact?: boolean;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  return (
    <label className={`plugin-search ${compact ? "compact" : ""}`}>
      <SearchIcon />
      <input
        ref={input}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {value.length > 0 && (
        <button type="button" aria-label="Clear search" onClick={() => {
          onChange("");
          // The button goes away with the query: the next typed word belongs in this field.
          input.current?.focus();
        }}>
          <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
            <path d="m6 6 8 8M14 6l-8 8" />
          </svg>
        </button>
      )}
    </label>
  );
}

/** SKILL.md frontmatter is metadata, not reading material. */
function stripSkillFrontmatter(markdown: string): string {
  const match = /^---\n[\s\S]*?\n---\n?/u.exec(markdown);
  return match !== null ? markdown.slice(match[0].length) : markdown;
}

function shortenHomePaths(problem: string, homeDir: string): string {
  const home = homeDir.replace(/[\\/]+$/u, "");
  if (home === "") return problem;
  return problem.replaceAll(home, (match, offset: number) => {
    const before = offset === 0 ? "" : problem.charAt(offset - 1);
    const after = problem.charAt(offset + match.length);
    return (before === "" || /[\s("'<=>]/u.test(before)) &&
      ["/", "\\", ":", ""].includes(after) ? "~" : match;
  });
}

/**
 * Why AgenC Core skipped or degraded some installed skills: a folder with no
 * SKILL.md, a name another skill already took, frontmatter that did not
 * parse. Collapsed by default; each line names the file to fix.
 */
function SkillProblems({ problems, homeDir }: { readonly problems: readonly string[]; readonly homeDir: string }): ReactNode {
  const omitted = problems.length === 101
    ? /^(\d+) more warnings? not shown$/u.exec(problems.at(-1) ?? "")
    : null;
  const count = omitted === null ? problems.length : problems.length - 1 + Number(omitted[1]);
  return (
    <details className="plugin-skill-problems">
      <summary>
        {count === 1 ? "1 skill warning" : `${count} skill warnings`}
      </summary>
      <ul>
        {problems.map((problem, index) => {
          const expanded = spellOutHidden(shortenHomePaths(problem, homeDir));
          // Each hidden character can become an eight-character label.
          const shown = expanded.length > 500 ? `${expanded.slice(0, 497)}...` : expanded;
          const split = shown.indexOf(": ");
          return (
            <li key={index}>
              {split > 0 && <code>{shown.slice(0, split)}</code>}
              {split > 0 ? ` ${shown.slice(split + 2)}` : shown}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function EmptyRows({ text }: { readonly text: string }): ReactNode {
  return <div className="plugin-empty">{text}</div>;
}

/**
 * The page's first catalog read: AgenC's catalog is fetched only here (owner,
 * 2026-11-22), about 12 s into a home that never opened Plugins. The list
 * says so meanwhile, in the app's ticker words, instead of "No plugins match".
 */
function CatalogLoading(): ReactNode {
  return <div className="plugin-empty"><MarketTicker className="plugin-ticker" text="getting agenc's plugins" /></div>;
}

function CapabilityRow({
  name,
  needsSetup,
  description,
  source,
  trust,
  updateLabel,
  icon,
  accent,
  logo,
  action,
  onOpen,
}: {
  readonly name: string;
  readonly needsSetup?: boolean;
  readonly description: string;
  readonly source?: string;
  readonly trust?: string;
  readonly updateLabel?: string;
  readonly icon: PluginUiPlugin["icon"];
  readonly accent?: string;
  readonly logo?: string;
  readonly action: ReactNode;
  readonly onOpen?: () => void;
}): ReactNode {
  return (
    <div
      className={`plugin-capability-row${onOpen !== undefined ? " plugin-capability-row-openable" : ""}`}
      {...(onOpen !== undefined
        ? {
            role: "button",
            tabIndex: 0,
            onClick: (event: { currentTarget: HTMLDivElement }) => { event.currentTarget.focus(); onOpen(); },
            onKeyDown: (event: { key: string; preventDefault: () => void }) => {
              if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(); }
            },
          }
        : {})}
    >
      <PluginIcon
        kind={icon}
        name={name}
        accent={accent}
        logo={logo}
        size="medium"
      />
      <div className="plugin-row-copy">
        <div className="plugin-row-name">{name}{needsSetup && (onOpen ? <button type="button" className="plugin-needs-setup" onClick={(event) => { event.stopPropagation(); onOpen(); window.requestAnimationFrame(focusPluginSettings); }}>Needs setup</button> : <span className="plugin-needs-setup">Needs setup</span>)}</div>
        <div className="plugin-row-description">{description}</div>
        {source !== undefined && source.length > 0 && (
          <div className="plugin-row-source">{source}</div>
        )}
        {trust !== undefined && <div className="plugin-trust-line">{trust}</div>}
        {updateLabel !== undefined && (
          <span className={updateLabel === "Update available"
            ? "plugin-update-badge" : "plugin-trust-line"}>{updateLabel}</span>
        )}
      </div>
      <div
        className="plugin-row-action"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {action}
      </div>
    </div>
  );
}

export function PluginsPane({
  initialSnapshot,
  initialError,
  initialManagerTab = null,
  homeDir = "",
  actions,
}: {
  readonly initialSnapshot: PluginUiSnapshot | null;
  readonly initialError?: string | null;
  readonly initialManagerTab?: ManagerTab | null;
  readonly homeDir?: string;
  readonly actions: PluginUiActions;
}): ReactNode {
  const [snapshot, setSnapshot] = useState<PluginUiSnapshot | null>(initialSnapshot);
  const [screen, setScreen] = useState<PaneScreen>(initialManagerTab === null ? "browse" : "manage");
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailReturnScreen = useRef<"browse" | "manage">("browse");
  const [skillDetail, setSkillDetail] = useState<PluginUiSkill | null>(null);
  const [skillMarkdown, setSkillMarkdown] = useState<string | null>(null);
  const [skillMenuOpen, setSkillMenuOpen] = useState(false);
  const skillDialogRef = useRef<HTMLElement | null>(null);
  const skillMenuRef = useRef<HTMLDivElement | null>(null);
  const skillMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const skillMenuOpenRef = useRef(skillMenuOpen);
  skillMenuOpenRef.current = skillMenuOpen;
  const closeSkillDetail = (): void => {
    setSkillDetail(null);
    setSkillMarkdown(null);
    setSkillMenuOpen(false);
  };
  useEffect(() => {
    if (skillDetail === null) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    skillDialogRef.current?.querySelector<HTMLButtonElement>("[data-plugin-dialog-close]")?.focus();
    const onKey = (event: KeyboardEvent): void => {
      const dialog = skillDialogRef.current;
      if (dialog === null) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (skillMenuOpenRef.current) {
          setSkillMenuOpen(false);
          skillMenuButtonRef.current?.focus();
        } else {
          setSkillDetail(null); setSkillMarkdown(null); setSkillMenuOpen(false);
        }
        return;
      }
      if (event.key !== "Tab") return;
      const controls = [...dialog.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")].filter(control => control.getClientRects().length > 0);
      const first = controls[0];
      const last = controls.at(-1);
      if (!first || !last) return;
      if (!dialog.contains(document.activeElement) || (event.shiftKey && document.activeElement === first)) {
        event.preventDefault(); (event.shiftKey ? last : first).focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first.focus();
      }
    };
    const onDown = (event: Event): void => {
      if (event.target instanceof Node && !skillMenuRef.current?.contains(event.target)) setSkillMenuOpen(false);
    };
    const onBlur = (): void => setSkillMenuOpen(false);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("click", onDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("click", onDown, true);
      window.removeEventListener("blur", onBlur);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [skillDetail?.id]);
  useEffect(() => {
    if (skillMenuOpen) skillMenuRef.current?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
  }, [skillMenuOpen]);
  useEffect(() => {
    const path = skillDetail?.path;
    if (path === undefined) {
      setSkillMarkdown(null);
      return;
    }
    let cancelled = false;
    void window.agenc
      .skillMarkdown(path)
      .then((markdown) => {
        if (!cancelled) setSkillMarkdown(stripSkillFrontmatter(markdown));
      })
      .catch(() => {
        if (!cancelled) setSkillMarkdown(null);
      });
    return () => {
      cancelled = true;
    };
  }, [skillDetail?.path]);
  const [browseTab, setBrowseTab] = useState<BrowseTab>("plugins");
  const [managerTab, setManagerTab] = useState<ManagerTab>(initialManagerTab ?? "plugins");
  const [query, setQuery] = useState("");
  const [pluginScope, setPluginScope] = useState<PluginScope>("public");
  const [skillScope, setSkillScope] = useState<SkillScope>("personal");
  const [refreshing, setRefreshing] = useState(false);
  /** The read this page made when it opened has not answered yet. */
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [error, setError] = useState<string | null>(initialError ? pluginErrorMessage(initialError) : null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [rowMenu, setRowMenu] = useState<string | null>(null);
  const [addMenu, setAddMenu] = useState(false);
  const [editingMcp, setEditingMcp] = useState<PluginUiMcp | null>(null);
  const addMenuRef = useRef<HTMLDivElement | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const ownedMcpConnections = useRef(new Set<string>());
  useEffect(() => () => {
    // A remount loses local busy state. Do not leave a browser flow running
    // without an owner or an accessible Cancel control.
    for (const name of ownedMcpConnections.current) {
      void actionsRef.current.cancelMcpAuthentication?.(name).catch(() => {});
    }
    ownedMcpConnections.current.clear();
  }, []);

  const refresh = async (quiet = false): Promise<PluginUiSnapshot> => {
    if (!quiet) setRefreshing(true);
    try {
      const next = await actionsRef.current.refresh();
      setSnapshot(next);
      setError(null);
      return next;
    } catch (failure) {
      const message = pluginErrorMessage(failure);
      setError(message);
      throw failure;
    } finally {
      if (!quiet) setRefreshing(false);
    }
  };

  useEffect(() => {
    let alive = true;
    void actionsRef.current
      .refresh()
      .then((next) => {
        if (alive) {
          setSnapshot(next);
          setError(null);
        }
      })
      .catch((failure: unknown) => {
        if (alive) setError(pluginErrorMessage(failure));
      })
      .finally(() => {
        if (alive) setCatalogLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const onDown = (event: MouseEvent): void => {
      if (
        addMenuRef.current !== null &&
        event.target instanceof Node &&
        !addMenuRef.current.contains(event.target)
      ) {
        setAddMenu(false);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setAddMenu(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  useEffect(() => {
    if (rowMenu === null) return;
    const dismissOutside = (event: Event): void => {
      if (event.target instanceof Node && !rowMenuRef.current?.contains(event.target)) {
        setRowMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      rowMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      setRowMenu(null);
    };
    const onBlur = (): void => setRowMenu(null);
    // Capture observes outside controls even when their handlers stop bubbling.
    // The wrapper includes the trigger and actions; never cancel the outside click.
    window.addEventListener("pointerdown", dismissOutside, true);
    window.addEventListener("click", dismissOutside, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", dismissOutside, true);
      window.removeEventListener("click", dismissOutside, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [rowMenu]);

  const run = async (key: string, operation: () => Promise<void>): Promise<void> => {
    setBusy((current) => new Set([...current, key]));
    setError(null);
    setRowMenu(null);
    try {
      await operation();
      await refresh(true);
    } catch (failure) {
      setError(pluginErrorMessage(failure));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const setPluginEnabled = async (
    pluginId: string,
    enabled: boolean,
  ): Promise<void> => {
    const plugin = snapshot?.plugins.find((candidate) => candidate.id === pluginId);
    if (plugin === undefined) return;
    const previousEnabled =
      snapshot?.plugins.find((plugin) => plugin.id === pluginId)?.enabled ??
      !enabled;
    setSnapshot((current) =>
      current === null
        ? current
        : {
            ...current,
            plugins: current.plugins.map((plugin) =>
              plugin.id === pluginId ? { ...plugin, enabled } : plugin,
            ),
          },
    );
    setBusy((current) => new Set([...current, `plugin:${pluginId}`]));
    try {
      await actionsRef.current.setEnabled(pluginOperationId(plugin), enabled);
      await refresh(true);
    } catch (failure) {
      setSnapshot((current) =>
        current === null
          ? current
          : {
              ...current,
              plugins: current.plugins.map((plugin) =>
                plugin.id === pluginId
                  ? { ...plugin, enabled: previousEnabled }
                  : plugin,
              ),
            },
      );
      setError(pluginErrorMessage(failure));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(`plugin:${pluginId}`);
        return next;
      });
    }
  };

  const setMcpEnabled = async (name: string, enabled: boolean): Promise<void> => {
    const key = `mcp:${name}`;
    if (busy.has(key)) return;
    setBusy((current) => new Set(current).add(key));
    const previousEnabled =
      snapshot?.mcps.find((mcp) => mcp.name === name)?.enabled ?? !enabled;
    setSnapshot((current) =>
      current === null
        ? current
        : {
            ...current,
            mcps: current.mcps.map((mcp) =>
              mcp.name === name ? { ...mcp, enabled } : mcp,
            ),
          },
    );
    try {
      await actionsRef.current.setMcpEnabled(name, enabled);
      await refresh(true);
    } catch (failure) {
      setSnapshot((current) =>
        current === null
          ? current
          : {
              ...current,
              mcps: current.mcps.map((mcp) =>
                mcp.name === name ? { ...mcp, enabled: previousEnabled } : mcp,
              ),
            },
      );
      setError(pluginErrorMessage(failure));
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const matches = (...values: readonly string[]): boolean =>
    normalizedQuery.length === 0 ||
    values.some((value) => value.toLowerCase().includes(normalizedQuery));

  const browsePlugins = useMemo(
    () =>
      (snapshot?.plugins ?? []).filter(
        (plugin) =>
          plugin.scope === pluginScope &&
          matches(plugin.name, plugin.description, plugin.source, plugin.category),
      ),
    // `matches` is deliberately derived from these two primitive values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshot, pluginScope, normalizedQuery],
  );
  const browseSkills = useMemo(
    () =>
      (snapshot?.skills ?? []).filter(
        (skill) =>
          skill.scope === skillScope &&
          matches(skill.name, skill.description, skill.source),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snapshot, skillScope, normalizedQuery],
  );

  const installedPlugins = (snapshot?.plugins ?? []).filter((plugin) => plugin.installed);
  const installedSkills = (snapshot?.skills ?? []).filter((skill) => skill.installed);

  const openManager = (tab: ManagerTab): void => {
    setScreen("manage");
    setManagerTab(tab);
    setDetailId(null);
    setQuery("");
    setRowMenu(null);
  };

  const saveMcp = async (config: PluginUiMcp): Promise<void> => {
    await actionsRef.current.saveMcp(config);
    await refresh(true);
  };

  const removeMcp = async (name: string): Promise<void> => {
    await actionsRef.current.removeMcp(name);
    await refresh(true);
  };

  const mcpAuthBusy = [...busy].some((key) => key.startsWith("mcp-auth:"));
  const mcpConnectionActions = (mcp: PluginUiMcp): ReactNode => <McpConnectionActions
    mcp={mcp} capabilities={snapshot?.mcpCapabilities}
    connecting={busy.has(`mcp-auth:${mcp.name}`)}
    disabled={mcpAuthBusy || busy.has(`mcp:${mcp.name}`) || busy.has(`mcp-logout:${mcp.name}`)}
    onConnect={() => void run(`mcp-auth:${mcp.name}`, async () => {
      ownedMcpConnections.current.add(mcp.name);
      try { await actionsRef.current.authenticateMcp(mcp.name); }
      catch (failure) { if (pluginErrorMessage(failure) !== "Connection cancelled.") throw failure; }
      finally { ownedMcpConnections.current.delete(mcp.name); }
    })}
    onCancel={actionsRef.current.cancelMcpAuthentication === undefined ? undefined
      : () => void run(`mcp-cancel:${mcp.name}`, () => actionsRef.current.cancelMcpAuthentication!(mcp.name))}
    onDisconnect={actionsRef.current.logoutMcp === undefined ? undefined
      : () => void run(`mcp-logout:${mcp.name}`, () => actionsRef.current.logoutMcp!(mcp.name))}
  />;

  const managerCounts: Readonly<Record<ManagerTab, number>> = {
    plugins: snapshot?.plugins.length ?? 0,
    apps: snapshot?.apps.length ?? 0,
    mcps: snapshot?.mcps.length ?? 0,
    skills: snapshot?.skills.length ?? 0,
    marketplace: snapshot?.marketplaces.length ?? 0,
  };
  const managerSearchPlaceholder: Readonly<Record<ManagerTab, string>> = {
    plugins: "Search plugins",
    apps: "Search apps",
    mcps: "Search MCP servers",
    skills: "Search skills",
    marketplace: "Search marketplaces",
  };
  const managerHeader = (
    <header className="plugin-manager-header">
      <button
        className="plugin-manager-back"
        aria-label="Back to plugin catalog"
        onClick={() => {
          setScreen("browse");
          setQuery("");
        }}
      >
        <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
          <path d="m11.5 4-5 5 5 5" />
        </svg>
      </button>
      <PluginTabs
        className="plugin-manager-tabs"
        ariaLabel="Plugin management"
        idPrefix="plugin-manager"
        value={managerTab}
        options={managerTabs.map((tab) => ({
          value: tab.id,
          label: (
            <>
              {tab.label} <span>{managerCounts[tab.id]}</span>
            </>
          ),
        }))}
        onChange={(tab) => {
          setScreen("manage");
          setManagerTab(tab);
          setQuery("");
        }}
      />
      <PluginSearch
        compact
        value={query}
        placeholder={managerSearchPlaceholder[managerTab]}
        onChange={setQuery}
      />
    </header>
  );

  // Keep the dialog outside individual routes so skill rows in management
  // open the same detail sheet as rows in the browse catalog.
  const content = (() => {
  if (screen === "mcp-edit") {
    return (
      <div className="plugins-pane plugins-pane-manager plugin-polished plugin-mcp-workspace">
        {managerHeader}
        <PluginMcpEditor
          key={editingMcp?.name ?? "new-mcp"}
          mcp={editingMcp}
          onBack={() => {
            setScreen("manage");
            setManagerTab("mcps");
          }}
          onSave={saveMcp}
          onRemove={removeMcp}
          oauthSupported={snapshot?.mcpCapabilities?.oauth === true}
        />
      </div>
    );
  }

  if (screen === "manage") {
    const filteredPlugins = (snapshot?.plugins ?? []).filter((plugin) =>
      matches(plugin.name, plugin.description, plugin.source),
    );
    const filteredApps = (snapshot?.apps ?? []).filter((app) =>
      matches(app.name, app.description, app.plugin),
    );
    const filteredMcps = (snapshot?.mcps ?? []).filter((mcp) =>
      matches(mcp.name, mcp.description, mcp.plugin ?? "", mcp.target),
    );
    const customMcps = filteredMcps.filter((mcp) => mcp.plugin === undefined);
    const pluginMcps = filteredMcps.filter((mcp) => mcp.plugin !== undefined);
    const filteredSkills = (snapshot?.skills ?? []).filter((skill) =>
      matches(skill.name, skill.description, skill.source),
    );
    const filteredMarketplaces = (snapshot?.marketplaces ?? []).filter((marketplace) =>
      matches(marketplace.name, marketplace.source, marketplace.ref ?? ""),
    );

    return (
      <div className={`plugins-pane plugins-pane-manager plugin-polished${managerTab === "mcps" ? " plugin-mcp-workspace" : ""}`}>
        {managerHeader}

        {error !== null && (
          <div className="plugin-error-banner" role="status">
            <span>{error}</span>
            <button onClick={() => void refresh().catch(() => undefined)}>Refresh</button>
          </div>
        )}

        <div
          id={`plugin-manager-panel-${managerTab}`}
          className={`plugin-manager-body plugin-tab-panel${managerTab === "mcps" ? " plugin-mcp-manager" : ""}`}
          key={managerTab}
          role="tabpanel"
          aria-labelledby={`plugin-manager-tab-${managerTab}`}
        >
          {managerTab === "plugins" && (
            <div className="plugin-dense-list">
              {filteredPlugins.length === 0 && (catalogLoading && normalizedQuery.length === 0
                ? <CatalogLoading />
                : <EmptyRows text="No plugins match this search." />)}
              {filteredPlugins.map((plugin) => {
                const key = `plugin:${plugin.id}`;
                return (
                  <CapabilityRow
                    key={plugin.id}
                    name={plugin.name}
                    needsSetup={(plugin.needsSetup?.length ?? 0) > 0}
                    description={plugin.description}
                    onOpen={() => { detailReturnScreen.current = "manage"; setDetailId(plugin.id); setScreen("browse"); }}
                    source={plugin.source}
                    trust={pluginTrustLabel(plugin)}
                    updateLabel={pluginUpdateLabel(plugin)}
                    icon={plugin.icon}
                    accent={plugin.accent}
                    logo={plugin.logo}
                    action={
                      plugin.installed ? (
                        <div className="plugin-row-controls">
                          {plugin.updateAvailable === true && (
                            <button
                              className="plugin-update-pill"
                              disabled={busy.has(key)}
                              onClick={() =>
                                void run(key, () =>
                                  actionsRef.current.update(
                                    pluginOperationId(plugin),
                                    plugin.installScope,
                                  ),
                                )
                              }
                            >
                              Update
                            </button>
                          )}
                          <PluginSwitch
                            checked={plugin.enabled}
                            label={`${plugin.enabled ? "Disable" : "Enable"} ${plugin.name}`}
                            disabled={busy.has(key)}
                            onChange={(enabled) => void setPluginEnabled(plugin.id, enabled)}
                          />
                          <div className="plugin-row-menu-wrap" ref={rowMenu === plugin.id ? rowMenuRef : null}>
                            <button
                              className="plugin-icon-button"
                              aria-label={`More actions for ${plugin.name}`}
                              aria-expanded={rowMenu === plugin.id}
                              onClick={() => setRowMenu(rowMenu === plugin.id ? null : plugin.id)}
                            >
                              <MoreIcon />
                            </button>
                            {rowMenu === plugin.id && (
                              <div className="plugin-row-menu">
                                <button
                                  onClick={() =>
                                    void run(key, () =>
                                      actionsRef.current.update(
                                        pluginOperationId(plugin),
                                        plugin.installScope,
                                      ),
                                    )
                                  }
                                >
                                  Update
                                </button>
                                <button
                                  className="danger"
                                  onClick={() =>
                                    void run(key, () =>
                                      actionsRef.current.uninstall(
                                        pluginOperationId(plugin),
                                        plugin.installScope,
                                      ),
                                    )
                                  }
                                >
                                  Uninstall
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ) : (
                        <button
                          className="plugin-install-button"
                          disabled={busy.has(key)}
                          onClick={() =>
                            void run(key, () => actionsRef.current.install(plugin.id))
                          }
                        >
                          {busy.has(key) ? "Installing…" : "Install"}
                        </button>
                      )
                    }
                  />
                );
              })}
            </div>
          )}

          {managerTab === "apps" && (
            <div className="plugin-dense-list">
              {filteredApps.length === 0 && <EmptyRows text="No apps match this search." />}
              {filteredApps.map((app: PluginUiApp) => {
                const owner = snapshot?.plugins.find((plugin) => plugin.id === app.plugin);
                return (
                  <CapabilityRow
                    key={app.id}
                    name={app.name}
                    description={app.description}
                    source={`From ${owner?.name ?? app.plugin}`}
                    icon={owner?.icon ?? app.icon}
                    accent={owner?.accent}
                    logo={owner?.logo}
                    action={
                      <button
                        className="plugin-secondary-button"
                        disabled={owner === undefined}
                        onClick={() => {
                          setManagerTab("plugins");
                          setQuery("");
                        }}
                      >
                        Manage plugin
                      </button>
                    }
                  />
                );
              })}
            </div>
          )}

          {managerTab === "mcps" && (
            <>
              <div className="plugin-manager-section-heading">
                <h2>Servers</h2>
                <button
                  className="plugin-secondary-button"
                  disabled={snapshot?.mcpCapabilities?.upsert !== true}
                  title={snapshot?.mcpCapabilities?.upsert === true ? undefined : "Update AgenC Core to configure MCP servers"}
                  onClick={() => {
                    setEditingMcp(null);
                    setScreen("mcp-edit");
                  }}
                >
                  <PlusIcon />
                  Add server
                </button>
              </div>
              <div className="plugin-server-list">
                {customMcps.length === 0 && (
                  <EmptyRows text="No custom MCP servers match this search." />
                )}
                {customMcps.map((mcp) => (
                  <div className="plugin-server-row" key={mcp.name}>
                    <div className="plugin-server-copy">
                      <div className="plugin-row-name" title={mcp.name}>{mcp.name}</div>
                    </div>
                    <div className="plugin-row-controls">
                      {mcpConnectionActions(mcp)}
                      <button
                        className="plugin-icon-button"
                        aria-label={`Configure ${mcp.name}`}
                        title={
                          mcp.editable
                            ? `Configure ${mcp.name}`
                            : "Managed by its plugin or authentication provider"
                        }
                        disabled={!mcp.editable || mcpAuthBusy}
                        onClick={() => {
                          setEditingMcp(mcp);
                          setScreen("mcp-edit");
                        }}
                      >
                        <GearIcon />
                      </button>
                      <PluginSwitch
                        checked={mcp.enabled}
                        label={`${mcp.enabled ? "Disable" : "Enable"} ${mcp.name}`}
                        disabled={busy.has(`mcp:${mcp.name}`) || mcpAuthBusy || snapshot?.mcpCapabilities?.setEnabled !== true}
                        onChange={(enabled) => void setMcpEnabled(mcp.name, enabled)}
                      />
                    </div>
                  </div>
                ))}
              </div>
              {pluginMcps.length > 0 && (
                <>
                  <div className="plugin-manager-section-heading plugin-plugin-mcps-heading">
                    <h2>From plugins</h2>
                  </div>
                  <div className="plugin-server-list">
                    {pluginMcps.map((mcp) => (
                      <div className="plugin-server-row" key={mcp.name}>
                        <div className="plugin-server-copy">
                          <div className="plugin-row-name" title={`${mcp.name} · From ${mcp.plugin}`}>{mcpDisplayName(mcp)}</div>
                        </div>
                        <div className="plugin-row-controls">
                          {mcpConnectionActions(mcp)}
                          {mcp.editable && (
                            <button
                              className="plugin-icon-button"
                              aria-label={`Configure ${mcp.name}`}
                              onClick={() => {
                                setEditingMcp(mcp);
                                setScreen("mcp-edit");
                              }}
                            >
                              <GearIcon />
                            </button>
                          )}
                          <PluginSwitch
                            checked={mcp.enabled}
                            label={`${mcp.enabled ? "Disable" : "Enable"} ${mcp.name}`}
                            disabled={busy.has(`mcp:${mcp.name}`) || mcpAuthBusy || snapshot?.mcpCapabilities?.setEnabled !== true}
                            onChange={(enabled) => void setMcpEnabled(mcp.name, enabled)}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </>
          )}

          {managerTab === "skills" && (
            <div className="plugin-dense-list">
              {(snapshot?.skillProblems?.length ?? 0) > 0 && (
                <SkillProblems problems={snapshot!.skillProblems!} homeDir={homeDir} />
              )}
              {filteredSkills.length === 0 && <EmptyRows text="No skills match this search." />}
              {filteredSkills.map((skill) => {
                const owner = snapshot?.plugins.find(
                  (plugin) => plugin.id === skill.pluginId,
                );
                return (
                  <CapabilityRow
                    key={skill.id}
                    name={skill.name}
                    description={skill.description}
                    source={skill.source}
                    onOpen={() => setSkillDetail(skill)}
                    icon={owner?.icon ?? skill.icon ?? "agenc"}
                    accent={owner?.accent}
                    logo={owner?.logo}
                    action={
                      skill.installed ? (
                        <div className="plugin-row-controls">
                          <span className="plugin-scope-label">
                            {skill.scope[0]?.toUpperCase()}{skill.scope.slice(1)}
                          </span>
                          {owner !== undefined && (
                            <button
                              className="plugin-secondary-button"
                              onClick={() => {
                                setManagerTab("plugins");
                                setQuery("");
                              }}
                            >
                              Manage plugin
                            </button>
                          )}
                        </div>
                      ) : (
                        <button
                          className="plugin-install-button"
                          disabled={busy.has(`skill:${skill.id}`)}
                          onClick={() =>
                            void run(`skill:${skill.id}`, () =>
                              actionsRef.current.install(skill.pluginId ?? skill.id),
                            )
                          }
                        >
                          {busy.has(`skill:${skill.id}`) ? "Installing…" : "Install"}
                        </button>
                      )
                    }
                  />
                );
              })}
            </div>
          )}

          {managerTab === "marketplace" && (
            <>
              <div className="plugin-manager-section-heading">
                <div>
                  <h2>Plugin marketplaces</h2>
                  {/* Only AgenC's own catalog is offered (product decision, 2026-11-22):
                      no other marketplace can be added here. */}
                  <p>AgenC offers plugins from its own catalog only.</p>
                </div>
              </div>
              <div className="plugin-marketplace-list">
                {filteredMarketplaces.length === 0 && (
                  <EmptyRows text="No marketplaces match this search." />
                )}
                {filteredMarketplaces.map((marketplace) => (
                  <div className="plugin-marketplace-row" key={marketplace.name}>
                    <PluginIcon
                      kind={marketplaceIcon(marketplace.name, marketplace.source)}
                      name={marketplace.name}
                      size="medium"
                    />
                    <div className="plugin-row-copy">
                      <div className="plugin-row-name">{marketplace.name}</div>
                      <div className="plugin-row-description">
                        {marketplace.pluginCount} plugins
                      </div>
                      <div className="plugin-row-source">
                        {marketplace.source}
                        {marketplace.ref !== undefined ? ` · ${marketplace.ref}` : ""}
                        {marketplace.sparse !== undefined ? ` · ${marketplace.sparse}` : ""}
                      </div>
                    </div>
                    <div className="plugin-row-controls">
                      <button
                        className="plugin-update-pill"
                        disabled={busy.has(`market:${marketplace.name}`)}
                        onClick={() =>
                          void run(`market:${marketplace.name}`, () =>
                            actionsRef.current.upgradeMarketplace(marketplace.name),
                          )
                        }
                      >
                        {marketplace.updateAvailable === true ? "Upgrade" : "Refresh"}
                      </button>
                      {!marketplace.builtIn && (
                        <button
                          className="plugin-icon-button plugin-trash-button"
                          aria-label={`Remove ${marketplace.name}`}
                          disabled={busy.has(`market:${marketplace.name}`)}
                          onClick={() =>
                            void run(`market:${marketplace.name}`, () =>
                              actionsRef.current.removeMarketplace(marketplace.name),
                            )
                          }
                        >
                          <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
                            <path d="M4 6h12M8 3h4l1 2H7l1-2ZM6 7.5l.6 8h6.8l.6-8M8.5 9v4.5M11.5 9v4.5" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

      </div>
    );
  }

  const detailPlugin =
    detailId !== null
      ? snapshot?.plugins.find((plugin) => plugin.id === detailId) ?? null
      : null;
  if (detailPlugin !== null) {
    const detailKey = `plugin:${detailPlugin.id}`;
    return (
      <div className="plugins-pane plugins-pane-browse plugins-pane-detail plugin-polished">
        <PluginDetailView
          plugin={detailPlugin}
          settingsSupported={snapshot?.settingsSupported === true}
          onSettingsGet={() => actionsRef.current.settingsGet(pluginOperationId(detailPlugin))}
          onSettingsSet={async (values) => { const result = await actionsRef.current.settingsSet(pluginOperationId(detailPlugin), values); void refresh(true).catch(() => {}); return result; }}
          onSettingsReset={async () => { const result = await actionsRef.current.settingsReset(pluginOperationId(detailPlugin)); void refresh(true).catch(() => {}); return result; }}
          busy={busy.has(detailKey)}
          onBack={() => { setDetailId(null); setScreen(detailReturnScreen.current); }}
          onInstall={() =>
            void run(detailKey, () => actionsRef.current.install(detailPlugin.id))
          }
          onTry={() => {
            window.dispatchEvent(
              new CustomEvent("agenc:try-plugin", {
                detail: { prompt: `@${detailPlugin.id.split("@")[0]} ` },
              }),
            );
          }}
          onUninstall={() =>
            void run(detailKey, () =>
              actionsRef.current.uninstall(
                pluginOperationId(detailPlugin),
                detailPlugin.installScope,
              ),
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="plugins-pane plugins-pane-browse plugin-polished">
      <header className="plugin-browse-toolbar">
        <PluginTabs
          className="plugin-segmented"
          ariaLabel="Browse extensions"
          idPrefix="plugin-browse"
          value={browseTab}
          options={browseTabs}
          onChange={(tab) => {
            setBrowseTab(tab);
            setQuery("");
          }}
        />
        <div className="plugin-toolbar-actions">
          <button
            className="plugin-icon-button"
            aria-label="Refresh plugins"
            disabled={refreshing}
            onClick={() => void refresh().catch(() => undefined)}
          >
            <RefreshIcon spinning={refreshing} />
          </button>
          <button
            className="plugin-icon-button"
            aria-label="Manage plugins"
            onClick={() => openManager(browseTab === "plugins" ? "plugins" : "skills")}
          >
            <GearIcon />
          </button>
          <div className="plugin-add-wrap" ref={addMenuRef}>
            <button
              className="plugin-add-button"
              aria-expanded={addMenu}
              onClick={() => setAddMenu(!addMenu)}
            >
              Add
            </button>
            {addMenu && (
              <div className="plugin-add-menu">
                <button
                  disabled={snapshot?.mcpCapabilities?.upsert !== true}
                  title={snapshot?.mcpCapabilities?.upsert === true ? undefined : "Update AgenC Core to configure MCP servers"}
                  onClick={() => {
                    setAddMenu(false);
                    setEditingMcp(null);
                    setManagerTab("mcps");
                    setScreen("mcp-edit");
                  }}
                >
                  <span className="plugin-add-menu-icon"><ServerIcon /></span>
                  <span>
                    <strong>Add MCP server</strong>
                    <small>stdio, HTTP, or SSE</small>
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <div
        id={`plugin-browse-panel-${browseTab}`}
        role="tabpanel"
        aria-labelledby={`plugin-browse-tab-${browseTab}`}
      >
        <div className="plugin-browse-intro plugin-tab-panel" key={browseTab}>
          <h1>{browseTab === "plugins" ? "Plugins" : "Skills"}</h1>
          <p>
            {browseTab === "plugins"
              ? "Work with AgenC across your favorite tools"
              : "Extend AgenC with task-specific skills"}
          </p>
        </div>

        <PluginSearch
          value={query}
          placeholder={browseTab === "plugins" ? "Search plugins" : "Search skills"}
          onChange={setQuery}
        />

        {error !== null && (
          <div className="plugin-error-banner" role="status">
            <span>{error}</span>
            <button onClick={() => void refresh().catch(() => undefined)}>Refresh</button>
          </div>
        )}

        <section
          className="plugin-installed-section plugin-tab-panel"
          key={`installed-${browseTab}`}
        >
          <div className="plugin-section-title">
            <h2>Installed</h2>
          </div>
          {browseTab === "plugins" ? (
            <div className="plugin-installed-strip">
              {installedPlugins.length === 0 && (
                <span className="plugin-installed-empty">Nothing installed yet</span>
              )}
              {installedPlugins.map((item) => (
                <button
                  key={item.id}
                  className="plugin-installed-icon"
                  title={item.name}
                  onClick={() => openManager("plugins")}
                >
                  <PluginIcon
                    kind={item.icon}
                    name={item.name}
                    accent={item.accent}
                    logo={item.logo}
                    size="large"
                  />
                  {item.enabled && <span className="plugin-installed-dot" />}
                </button>
              ))}
            </div>
          ) : (
            <>
              <div className="plugin-catalog-grid plugin-installed-skills-grid">
                {installedSkills.length === 0 && (
                  <span className="plugin-installed-empty">Nothing installed yet</span>
                )}
                {installedSkills.slice(0, 6).map((skill) => {
                  const owner = snapshot?.plugins.find(
                    (plugin) => plugin.id === skill.pluginId,
                  );
                  return (
                    <CapabilityRow
                      key={skill.id}
                      name={skill.name}
                      description={skill.description}
                      source={skill.source}
                      onOpen={() => setSkillDetail(skill)}
                      icon={owner?.icon ?? skill.icon ?? "agenc"}
                      accent={owner?.accent}
                      logo={owner?.logo}
                      action={null}
                    />
                  );
                })}
              </div>
              {installedSkills.length > 0 && (
                <button
                  className="plugin-see-more plugin-installed-skills-more"
                  onClick={() => openManager("skills")}
                >
                  {installedSkills.length > 6
                    ? `See ${installedSkills.length - 6} more installed skills`
                    : "See all installed skills"}
                  <ChevronRightIcon />
                </button>
              )}
            </>
          )}
        </section>

        {browseTab === "plugins" ? (
          <>
            <PluginTabs
              className="plugin-segmented plugin-filter-tabs"
              ariaLabel="Plugin source"
              mode="filters"
              value={pluginScope}
              options={pluginSourceTabs}
              onChange={setPluginScope}
            />
            <div className="plugin-catalog-sections plugin-tab-panel" key={pluginScope}>
              {pluginCategories.map((category) => {
                const plugins = browsePlugins.filter((plugin) => plugin.category === category);
                if (plugins.length === 0) return null;
                const visible = plugins.slice(0, 6);
                const overflow = plugins.slice(6);
                return (
                  <section className="plugin-catalog-section" key={category}>
                    <h2>{category}</h2>
                    <div className="plugin-catalog-grid">
                      {visible.map((plugin) => {
                        const key = `plugin:${plugin.id}`;
                        return (
                          <CapabilityRow
                            key={plugin.id}
                            name={plugin.name}
                            needsSetup={(plugin.needsSetup?.length ?? 0) > 0}
                            description={plugin.description}
                            trust={pluginTrustLabel(plugin)}
                            updateLabel={pluginUpdateLabel(plugin)}
                            onOpen={() => { detailReturnScreen.current = "browse"; setDetailId(plugin.id); }}
                            icon={plugin.icon}
                            accent={plugin.accent}
                            logo={plugin.logo}
                            action={
                              plugin.installed ? (
                                <div className="plugin-row-menu-wrap" ref={rowMenu === `browse:${plugin.id}` ? rowMenuRef : null}>
                                  <button
                                    className="plugin-icon-button"
                                    aria-label={`More actions for ${plugin.name}`}
                                    aria-expanded={rowMenu === `browse:${plugin.id}`}
                                    onClick={() =>
                                      setRowMenu(
                                        rowMenu === `browse:${plugin.id}`
                                          ? null
                                          : `browse:${plugin.id}`,
                                      )
                                    }
                                  >
                                    <MoreIcon />
                                  </button>
                                  {rowMenu === `browse:${plugin.id}` && (
                                    <div className="plugin-row-menu">
                                      <button
                                        onClick={() => {
                                          setRowMenu(null);
                                          window.dispatchEvent(
                                            new CustomEvent("agenc:try-plugin", {
                                              detail: {
                                                prompt: `@${plugin.id.split("@")[0]} `,
                                              },
                                            }),
                                          );
                                        }}
                                      >
                                        Try now
                                      </button>
                                      <button
                                        onClick={() => {
                                          openManager("plugins");
                                          setQuery(plugin.name);
                                        }}
                                      >
                                        Manage
                                      </button>
                                      <button
                                        className="plugin-row-menu-danger"
                                        onClick={() => {
                                          setRowMenu(null);
                                          void run(key, () =>
                                            actionsRef.current.uninstall(
                                              pluginOperationId(plugin),
                                              plugin.installScope,
                                            ),
                                          );
                                        }}
                                      >
                                        Uninstall
                                      </button>
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <button
                                  className="plugin-install-button"
                                  disabled={busy.has(key)}
                                  onClick={() =>
                                    void run(key, () => actionsRef.current.install(plugin.id))
                                  }
                                >
                                  {busy.has(key) ? "Installing…" : "Install"}
                                </button>
                              )
                            }
                          />
                        );
                      })}
                    </div>
                    {overflow.length > 0 && (
                      <button
                        className="plugin-see-more"
                        onClick={() => openManager("plugins")}
                      >
                        <span className="plugin-see-more-icons">
                          {overflow.slice(0, 3).map((plugin) => (
                            <PluginIcon
                              key={plugin.id}
                              kind={plugin.icon}
                              name={plugin.name}
                              accent={plugin.accent}
                              logo={plugin.logo}
                              size="small"
                            />
                          ))}
                        </span>
                        See{" "}
                        {overflow
                          .slice(0, 2)
                          .map((plugin) => plugin.name)
                          .join(", ")}
                        {overflow.length > 2 ? ", and more" : ""}
                        <ChevronRightIcon />
                      </button>
                    )}
                  </section>
                );
              })}
              {browsePlugins.length === 0 && (catalogLoading && pluginScope === "public" && normalizedQuery.length === 0
                ? <CatalogLoading />
                : <EmptyRows text="No plugins match these filters." />)}
            </div>
          </>
        ) : (
          <>
            <PluginTabs
              className="plugin-segmented plugin-filter-tabs"
              ariaLabel="Skill source"
              mode="filters"
              value={skillScope}
              options={skillSourceTabs}
              onChange={setSkillScope}
            />
            <section
              className="plugin-catalog-section plugin-skills-section plugin-tab-panel"
              key={skillScope}
            >
              <h2>
                {skillScope === "personal"
                  ? "Personal skills"
                  : skillScope === "system"
                    ? "System skills"
                    : "Recommended"}
              </h2>
              <div className="plugin-catalog-grid">
                {browseSkills.map((skill: PluginUiSkill) => {
                  const owner = snapshot?.plugins.find(
                    (plugin) => plugin.id === skill.pluginId,
                  );
                  return (
                    <CapabilityRow
                      key={skill.id}
                      name={skill.name}
                      description={skill.description}
                      source={skill.source}
                      onOpen={() => setSkillDetail(skill)}
                      icon={owner?.icon ?? skill.icon ?? "agenc"}
                      accent={owner?.accent}
                      logo={owner?.logo}
                      action={
                        skill.installed ? (
                          null
                        ) : (
                          <button
                            className="plugin-install-button"
                            onClick={() =>
                              void run(`skill:${skill.id}`, () =>
                                actionsRef.current.install(skill.pluginId ?? skill.id),
                              )
                            }
                          >
                            Install
                          </button>
                        )
                      }
                    />
                  );
                })}
              </div>
              {browseSkills.length === 0 && <EmptyRows text={normalizedQuery ? "No skills match these filters." : "No skills here yet."} />}
              <button className="plugin-see-more" onClick={() => openManager("skills")}>
                See all skills
                <ChevronRightIcon />
              </button>
            </section>
          </>
        )}

      </div>
    </div>
  );
  })();
  return <>
    {content}
    {skillDetail !== null && (() => {
          const owner = snapshot?.plugins.find(
            (plugin) => plugin.id === skillDetail.pluginId,
          );
          const key = owner !== undefined ? `plugin:${owner.id}` : skillDetail.id;
          const fileBacked = skillDetail.path !== undefined;
          return createPortal(
            <div
              className="plugin-modal-backdrop plugin-polished"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) closeSkillDetail();
              }}
            >
              <section
                ref={skillDialogRef}
                className={`plugin-skill-dialog${fileBacked ? " plugin-skill-dialog-sized" : ""}`}
                role="dialog"
                aria-modal="true"
                aria-label={skillDetail.name}
              >
                <div className="plugin-skill-dialog-top">
                  <PluginIcon
                    kind={owner?.icon ?? skillDetail.icon ?? "agenc"}
                    name={skillDetail.name}
                    accent={owner?.accent}
                    logo={owner?.logo}
                    size="hero"
                  />
                  <div className="plugin-skill-dialog-heading">
                    <span className="plugin-skill-dialog-tag">Skill</span>
                    <h1 className="plugin-skill-dialog-title" title={skillDetail.name}>{skillDetail.name}</h1>
                  </div>
                  <div className="plugin-skill-dialog-top-actions">
                    {owner !== undefined && owner.installed && (
                      <PluginSwitch
                        compact
                        checked={owner.enabled}
                        label={`${owner.enabled ? "Disable" : "Enable"} ${skillDetail.name}`}
                        disabled={busy.has(key)}
                        onChange={(enabled) =>
                          void setPluginEnabled(owner.id, enabled)
                        }
                      />
                    )}
                    {fileBacked && (
                      <div className="plugin-row-menu-wrap" ref={skillMenuRef}>
                        <button
                          ref={skillMenuButtonRef}
                          className="plugin-icon-button"
                          aria-label="Skill actions"
                          aria-haspopup="menu"
                          aria-controls={skillMenuOpen ? "plugin-skill-actions-menu" : undefined}
                          aria-expanded={skillMenuOpen}
                          onClick={() => setSkillMenuOpen((open) => !open)}
                        >
                          <MoreIcon />
                        </button>
                        {skillMenuOpen && (
                          <div className="plugin-row-menu plugin-detail-menu" id="plugin-skill-actions-menu" role="menu" aria-label="Skill actions" onKeyDown={(event) => {
                            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                            event.preventDefault();
                            const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='menuitem']")];
                            const index = items.indexOf(document.activeElement as HTMLButtonElement);
                            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
                            items[next]?.focus();
                          }}>
                            <button
                              role="menuitem"
                              onClick={() => {
                                setSkillMenuOpen(false);
                                void window.agenc.skillOpen(skillDetail.path!);
                              }}
                            >
                              Open
                            </button>
                            <button
                              role="menuitem"
                              onClick={() => {
                                setSkillMenuOpen(false);
                                void window.agenc.skillReveal(skillDetail.path!);
                              }}
                            >
                              Reveal in Finder
                            </button>
                            <button
                              role="menuitem"
                              onClick={() => {
                                setSkillMenuOpen(false);
                                if (skillMarkdown !== null) {
                                  void navigator.clipboard?.writeText(skillMarkdown);
                                }
                              }}
                            >
                              Copy Markdown
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    <button
                      className="plugin-icon-button"
                      aria-label="Close"
                      data-plugin-dialog-close
                      onClick={closeSkillDetail}
                    >
                      <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="m4.5 4.5 11 11m0-11-11 11" /></svg>
                    </button>
                  </div>
                </div>
                <p className="plugin-skill-dialog-description">
                  {skillDetail.description}
                </p>
                <div className="plugin-skill-dialog-body">
                  {skillMarkdown !== null ? (
                    <Markdown text={skillMarkdown} />
                  ) : (
                    <>
                      <h2>Purpose</h2>
                      <p>{skillDetail.description}</p>
                      {skillDetail.whenToUse !== undefined && (
                        <>
                          <h2>When to Use</h2>
                          <p>{skillDetail.whenToUse}</p>
                        </>
                      )}
                      {skillDetail.argumentHint !== undefined && (
                        <>
                          <h2>Arguments</h2>
                          <p>{skillDetail.argumentHint}</p>
                        </>
                      )}
                      <h2>Source</h2>
                      <p>{skillDetail.source}</p>
                      {owner !== undefined && (
                        <>
                          <h2>Provided by</h2>
                          <p>
                            {owner.name}
                            {owner.version !== undefined
                              ? ` · v${owner.version}`
                              : ""}
                          </p>
                        </>
                      )}
                    </>
                  )}
                </div>
                <footer className="plugin-skill-dialog-footer">
                  {owner !== undefined && owner.installed ? (
                    <button
                      className="plugin-skill-dialog-uninstall"
                      disabled={busy.has(key)}
                      onClick={() => {
                        closeSkillDetail();
                        void run(key, () =>
                          actionsRef.current.uninstall(pluginOperationId(owner), owner.installScope),
                        );
                      }}
                    >
                      Uninstall
                    </button>
                  ) : fileBacked &&
                    !skillDetail.source.toLowerCase().includes("built-in") ? (
                    <button
                      className="plugin-skill-dialog-uninstall"
                      onClick={() => {
                        const path = skillDetail.path!;
                        closeSkillDetail();
                        void window.agenc
                          .skillTrash(path)
                          .then(() => actionsRef.current.refresh())
                          .then((next) => setSnapshot(next))
                          .catch(() => undefined);
                      }}
                    >
                      Uninstall
                    </button>
                  ) : (
                    <span />
                  )}
                  {owner !== undefined && !owner.installed ? (
                    <button
                      className="plugin-primary-button"
                      disabled={busy.has(key)}
                      onClick={() =>
                        void run(key, () => actionsRef.current.install(owner.id))
                      }
                    >
                      {busy.has(key) ? "Installing…" : "Install"}
                    </button>
                  ) : (
                    <button
                      className="plugin-primary-button plugin-skill-dialog-try"
                      onClick={() => {
                        const slug =
                          skillDetail.id.split(":skill:").pop() ?? skillDetail.name;
                        closeSkillDetail();
                        window.dispatchEvent(
                          new CustomEvent("agenc:try-plugin", {
                            detail: { prompt: `/${slug} ` },
                          }),
                        );
                      }}
                    >
                      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
                        <path d="M5 3.5a.5.5 0 0 1 .77-.42l7 4.5a.5.5 0 0 1 0 .84l-7 4.5A.5.5 0 0 1 5 12.5Z" />
                      </svg>
                      <span>Try now</span>
                    </button>
                  )}
                </footer>
              </section>
            </div>,
            document.body,
          );
        })()}
  </>;
}
