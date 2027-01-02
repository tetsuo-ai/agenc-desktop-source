import { httpsLink } from "../../../../shared/httpsLink.js";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { displayPluginArgumentHint } from "../../../../shared/pluginArgumentHint.js";
import { slugName } from "../../../../shared/slugName.js";

import { PluginIcon } from "./PluginIcon.js";
import { pluginTrustLabel, pluginUpdateLabel, type PluginUiPlugin } from "./pluginUiTypes.js";
import type { PluginSettingsResult, PluginSettingsSetParams } from "../../../../shared/types.js";
import { focusPluginSettings, PluginSettingsSection } from "./PluginSettingsSection.js";

function LinkOutIcon(): ReactNode {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M14 5h5v5M19 5l-8 8M9 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ArrowIcon(): ReactNode {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d="M5 12h14m-6-6 6 6-6 6"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function InformationRow({
  label,
  value,
  href,
}: {
  readonly label: string;
  readonly value?: string;
  readonly href?: string;
}): ReactNode {
  href = httpsLink(href);
  if (value === undefined && href === undefined) return null;
  return (
    <div className="plugin-detail-info-row">
      <span className="plugin-detail-info-label">{label}</span>
      {href !== undefined ? (
        <a
          className="plugin-detail-info-link"
          href={href}
          target="_blank"
          rel="noreferrer"
          aria-label={label}
        >
          {value ?? <LinkOutIcon />}
        </a>
      ) : (
        <span className="plugin-detail-info-value">{value}</span>
      )}
    </div>
  );
}

function DigestCopy({ digest }: { readonly digest: string }): ReactNode {
  const [label, setLabel] = useState<"Copy" | "Copying…" | "Copied" | "Copy failed">("Copy");
  const inFlight = useRef(false);
  useEffect(() => () => { inFlight.current = false; }, []);
  useEffect(() => {
    if (label !== "Copied" && label !== "Copy failed") return;
    const timer = window.setTimeout(() => setLabel("Copy"), 1600);
    return () => window.clearTimeout(timer);
  }, [label]);

  const copy = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLabel("Copying…");
    try {
      if (window.agenc?.clipboardWrite) await window.agenc.clipboardWrite(digest);
      else await navigator.clipboard.writeText(digest);
      if (inFlight.current) setLabel("Copied");
    } catch {
      if (inFlight.current) setLabel("Copy failed");
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <>
      <button className="plugin-digest-copy" type="button"
        title={digest}
        aria-label="Copy full payload digest"
        aria-disabled={label === "Copying…"}
        onClick={() => void copy()}>
        {digest.slice(0, 19)}… {label}
      </button>
      <span className="visually-hidden" role="status" aria-label="Payload digest">
        {label === "Copy" ? "" : label}
      </span>
    </>
  );
}

/**
 * Full-page plugin sheet: breadcrumb, identity header, example-prompt
 * hero, long description, the plugin's own skills, and the manifest
 * information block. Every field comes from the verified catalog row —
 * nothing here is invented client-side.
 */
export function PluginDetailView({
  plugin,
  busy,
  onBack,
  onInstall,
  onTry,
  onUninstall,
  settingsSupported = false,
  onSettingsGet,
  onSettingsSet,
  onSettingsReset,
}: {
  readonly plugin: PluginUiPlugin;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onInstall: () => void;
  readonly onTry: (prompt?: string) => void;
  readonly onUninstall: () => void;
  readonly settingsSupported?: boolean;
  readonly onSettingsGet: () => Promise<PluginSettingsResult>;
  readonly onSettingsSet: (values: PluginSettingsSetParams["values"]) => Promise<PluginSettingsResult>;
  readonly onSettingsReset: () => Promise<PluginSettingsResult>;
}): ReactNode {
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const [settings, setSettings] = useState<PluginSettingsResult | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const getSettingsRef = useRef(onSettingsGet);
  getSettingsRef.current = onSettingsGet;
  useEffect(() => {
    if (!plugin.installed || !settingsSupported) return;
    let active = true;
    setSettings(null);
    setSettingsError(null);
    void getSettingsRef.current().then((result) => { if (active) setSettings(result); }).catch((failure: unknown) => { if (active) setSettingsError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { active = false; };
  }, [plugin.id, plugin.installed, settingsSupported]);
  useEffect(() => {
    if (!menuOpen) return;
    menuRef.current?.querySelector<HTMLButtonElement>("[role='menuitem']")?.focus();
    const onDown = (event: MouseEvent): void => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    const onBlur = (): void => setMenuOpen(false);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("click", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("click", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onBlur);
    };
  }, [menuOpen]);
  const prompts = (plugin.prompts ?? []).slice(0, 3);
  const skills = plugin.skills ?? [];
  const commands = plugin.commands ?? [];
  const capabilities = (plugin.capabilities ?? []).map((capability) => slugName(capability));
  const shareUrl =
    httpsLink(plugin.websiteUrl) ?? "https://github.com/tetsuo-ai/agenc-plugins";

  return (
    <div className="plugin-detail">
      <nav className="plugin-detail-breadcrumb" aria-label="Breadcrumb">
        <button onClick={onBack}>Plugins</button>
        <span aria-hidden>›</span>
        <span className="plugin-detail-breadcrumb-current">{plugin.name}</span>
      </nav>

      <div className="plugin-detail-body">
        <header className="plugin-detail-header">
          <PluginIcon
            kind={plugin.icon}
            name={plugin.name}
            accent={plugin.accent}
            logo={plugin.logo}
            size="hero"
          />
          <div className="plugin-detail-title-row">
            <div className="plugin-detail-title">
              <h1>{plugin.name}</h1>
              <p>{plugin.description}</p>
              {plugin.installed && pluginTrustLabel(plugin) !== undefined && (
                <p className="plugin-trust-line">{pluginTrustLabel(plugin)}</p>
              )}
              {plugin.installed && pluginUpdateLabel(plugin) !== undefined && (
                <span className={pluginUpdateLabel(plugin) === "Update available"
                  ? "plugin-update-badge" : "plugin-trust-line"}>{pluginUpdateLabel(plugin)}</span>
              )}
              {(plugin.needsSetup?.length ?? 0) > 0 && (settingsSupported ? <button type="button" className="plugin-needs-setup plugin-needs-setup-link" onClick={focusPluginSettings}>Needs setup</button> : <span className="plugin-needs-setup">Needs setup</span>)}
            </div>
            <div className="plugin-detail-actions">
              {plugin.installed && (
                <div className="plugin-row-menu-wrap" ref={menuRef}>
                  <button
                    ref={menuButtonRef}
                    className="plugin-icon-button"
                    aria-label={`More actions for ${plugin.name}`}
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((open) => !open)}
                  >
                    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><circle cx="4" cy="10" r="1" /><circle cx="10" cy="10" r="1" /><circle cx="16" cy="10" r="1" /></svg>
                  </button>
                  {menuOpen && (
                    <div className="plugin-row-menu plugin-detail-menu" role="menu" aria-label="Plugin actions">
                      <button
                        role="menuitem"
                        className="plugin-row-menu-danger"
                        onClick={() => {
                          setMenuOpen(false);
                          onUninstall();
                        }}
                      >
                        Uninstall
                      </button>
                    </div>
                  )}
                </div>
              )}
              <button
                className="plugin-secondary-button"
                onClick={() => {
                  void navigator.clipboard?.writeText(shareUrl);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1600);
                }}
              >
                {copied ? "Copied" : "Copy link"}
              </button>
              {plugin.installed ? (
                <button
                  className="plugin-primary-button"
                  onClick={() => onTry()}
                >
                  Try now
                </button>
              ) : (
                <button
                  className="plugin-primary-button"
                  disabled={busy}
                  onClick={onInstall}
                >
                  {busy ? "Installing…" : "Install"}
                </button>
              )}
            </div>
          </div>
        </header>

        {prompts.length > 0 && (
          <div
            className="plugin-detail-hero"
            style={
              plugin.accent !== undefined
                ? ({ "--plugin-hero-accent": plugin.accent } as CSSProperties)
                : undefined
            }
          >
            {prompts.map((prompt) => (
              <button
                key={prompt}
                className="plugin-detail-prompt"
                onClick={() =>
                  plugin.installed ? onTry(prompt) : onInstall()
                }
              >
                <span className="plugin-detail-prompt-brand">
                  <PluginIcon
                    kind={plugin.icon}
                    name={plugin.name}
                    accent={plugin.accent}
                    logo={plugin.logo}
                    size="small"
                  />
                  {plugin.name}
                </span>
                <span className="plugin-detail-prompt-text">{prompt}</span>
                <span className="plugin-detail-prompt-go" aria-hidden>
                  <ArrowIcon />
                </span>
              </button>
            ))}
          </div>
        )}

        {plugin.longDescription !== undefined && (
          <p className="plugin-detail-long">{plugin.longDescription}</p>
        )}

        {skills.length > 0 && (
          <section className="plugin-detail-section">
            <h2>
              Skills <span>{skills.length}</span>
            </h2>
            {skills.map((skill) => (
              <div className="plugin-detail-component" key={skill.name}>
                <PluginIcon
                  kind={plugin.icon}
                  name={plugin.name}
                  accent={plugin.accent}
                  logo={plugin.logo}
                  size="small"
                />
                <div className="plugin-detail-component-copy">
                  <div className="plugin-detail-component-name">
                    {skill.displayName?.trim() || slugName(skill.name)}
                  </div>
                  {skill.description !== undefined && (
                    <div className="plugin-detail-component-description">
                      {skill.description}
                    </div>
                  )}
                </div>
                {plugin.enabled && (
                  <span className="plugin-detail-component-state">Enabled</span>
                )}
              </div>
            ))}
          </section>
        )}

        {commands.length > 0 && (
          <section className="plugin-detail-section">
            <h2>
              Commands <span>{commands.length}</span>
            </h2>
            {commands.map((command) => (
              <div className="plugin-detail-component" key={command.name}>
                <div className="plugin-detail-component-copy">
                  <div className="plugin-detail-component-name">
                    /{command.name}
                  </div>
                  {command.description !== undefined && (
                    <div className="plugin-detail-component-description">
                      {command.description}
                    </div>
                  )}
                  {displayPluginArgumentHint(command.argumentHint) !== undefined && (
                    <div className="plugin-detail-component-hint">{displayPluginArgumentHint(command.argumentHint)}</div>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}

        {plugin.installed && settingsSupported && (settings === null ? <section id="plugin-settings" tabIndex={-1} className="plugin-detail-section"><h2>Settings</h2><p>{settingsError ?? "Loading settings…"}</p></section> : <PluginSettingsSection settings={settings} onSave={onSettingsSet} onReset={onSettingsReset} />)}

        <section className="plugin-detail-section">
          <h2>Information</h2>
          <div className="plugin-detail-info">
            {capabilities.length > 0 && (
              <InformationRow
                label="Capabilities"
                value={capabilities.join(", ")}
              />
            )}
            <InformationRow label="Developer" value={plugin.developer} />
            {plugin.categoryLabel !== undefined && (
              <InformationRow
                label="Category"
                value={slugName(plugin.categoryLabel)}
              />
            )}
            <InformationRow label="Version" value={plugin.version} />
            <InformationRow label="Source" value={
              plugin.sourceKind === "marketplace"
                ? `Marketplace · ${plugin.sourceLocation ?? plugin.source}`
                : plugin.sourceKind === "git"
                  ? `Git · ${plugin.sourceLocation ?? plugin.source}`
                  : plugin.sourceKind === "local"
                    ? `Local path · ${plugin.sourceLocation ?? plugin.source}`
                    : plugin.sourceLocation ?? plugin.source
            } />
            <InformationRow label="Source path" value={plugin.sourcePath} />
            <InformationRow label="Commit" value={plugin.sourceCommit} />
            <InformationRow label="Last refresh" value={plugin.lastRefreshTime} />
            {plugin.payloadDigest !== undefined && (
              <div className="plugin-detail-info-row">
                <span className="plugin-detail-info-label">Payload digest</span>
                <DigestCopy key={`${plugin.id}:${plugin.payloadDigest}`} digest={plugin.payloadDigest} />
              </div>
            )}
            {plugin.websiteUrl !== undefined && (
              <InformationRow label="Website" href={plugin.websiteUrl} />
            )}
            {plugin.privacyPolicyUrl !== undefined && (
              <InformationRow
                label="Privacy Policy"
                href={plugin.privacyPolicyUrl}
              />
            )}
            {plugin.termsOfServiceUrl !== undefined && (
              <InformationRow
                label="Terms of Service"
                href={plugin.termsOfServiceUrl}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
