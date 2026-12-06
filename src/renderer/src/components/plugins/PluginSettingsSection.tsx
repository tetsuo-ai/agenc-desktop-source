import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { PluginSettingsResult, PluginSettingsSetParams } from "../../../../shared/types.js";

type Draft = Record<string, string | number | boolean | string[]>;
type Values = PluginSettingsSetParams["values"];
const hasOwn = (record: object, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);
function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return hasOwn(record, key) ? record[key] : undefined;
}

export async function savePluginSettings(
  settings: PluginSettingsResult,
  changes: Draft,
  save: (values: Values) => Promise<PluginSettingsResult>,
): Promise<PluginSettingsResult> {
  const values: Record<string, string | number | boolean | string[]> = Object.create(null);
  for (const [key, field] of Object.entries(settings.schema)) {
    const raw = ownValue(changes, key);
    if (raw === undefined || (field.sensitive && raw === "")) continue;
    if (field.type === "number") {
      const number = typeof raw === "number" ? raw : Number(raw);
      if (raw === "" || !Number.isFinite(number)) throw new Error(`${field.title} must be a number`);
      if (field.min !== undefined && number < field.min) throw new Error(`${field.title} must be at least ${field.min}`);
      if (field.max !== undefined && number > field.max) throw new Error(`${field.title} must be at most ${field.max}`);
      values[key] = number;
    } else if (field.type === "boolean") {
      if (typeof raw !== "boolean") throw new Error(`${field.title} must be true or false`);
      values[key] = raw;
    } else {
      if (field.multiple && field.type === "string") {
        const entries = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\r?\n/u) : null;
        if (entries === null) throw new Error(`${field.title} must be text`);
        values[key] = entries;
      } else {
        if (typeof raw !== "string") throw new Error(`${field.title} must be text`);
        values[key] = raw;
      }
    }
  }
  for (const [key, field] of Object.entries(settings.schema)) {
    if (!field.required) continue;
    if (!hasOwn(values, key)) continue;
    const value = values[key];
    if (value === "" || (Array.isArray(value) && value.length === 0)) {
      throw new Error(`${field.title} is required`);
    }
  }
  return save(values);
}

export function resetPluginSettings(reset: () => Promise<PluginSettingsResult>): Promise<PluginSettingsResult> {
  return reset();
}

export function focusPluginSettings(): void {
  const section = document.getElementById("plugin-settings");
  section?.scrollIntoView({ block: "start" });
  section?.focus({ preventScroll: true });
}

export function PluginSettingsSection({ settings, onSave, onReset }: {
  readonly settings: PluginSettingsResult;
  readonly onSave: (values: Values) => Promise<PluginSettingsResult>;
  readonly onReset: () => Promise<PluginSettingsResult>;
}): ReactNode {
  const [current, setCurrent] = useState(settings);
  // Replacement secrets live only in this form's draft until save or reset completes.
  const [draft, setDraft] = useState<Draft>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const mutationInFlight = useRef(false);
  useEffect(() => { setCurrent(settings); setDraft({}); }, [settings]);
  if (Object.keys(current.schema).length === 0) return null;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      const updated = await savePluginSettings(current, draft, onSave);
      setCurrent(updated);
      setDraft({});
      setSaved(true);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { mutationInFlight.current = false; setBusy(false); }
  };
  const reset = async (): Promise<void> => {
    if (mutationInFlight.current) return;
    const secretNames = Object.entries(current.schema)
      .filter(([key, field]) => field.sensitive && ownValue(current.sensitiveSet, key) === true)
      .map(([, field]) => field.title);
    const message = secretNames.length > 0
      ? `Reset all settings? This will also delete saved secrets: ${secretNames.join(", ")}.`
      : "Reset all settings?";
    if (!window.confirm(message)) return;
    mutationInFlight.current = true;
    setError(null);
    setBusy(true);
    try {
      setCurrent(await resetPluginSettings(onReset));
      setDraft({});
      setSaved(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { mutationInFlight.current = false; setBusy(false); }
  };

  return <section className="plugin-detail-section plugin-settings-section" id="plugin-settings" tabIndex={-1}>
    <h2>Settings</h2>
    <p>Changes apply when the plugin server starts again, so new sessions use them. A session that is already running keeps the settings it started with.</p>
    <form onSubmit={(event) => void submit(event)} noValidate>
      {Object.entries(current.schema).map(([key, field]) => {
        const draftValue = ownValue(draft, key);
        const savedValue = ownValue(current.values, key);
        const defaultBoolean = typeof field.default === "boolean" ? field.default : undefined;
        const value = draftValue ?? (field.sensitive ? "" : savedValue ?? (field.type === "boolean" ? defaultBoolean : undefined) ?? "");
        const booleanUnset = savedValue === undefined && defaultBoolean === undefined;
        // Core accepts a single string for a multiple-value field, saved or as
        // its default, so both become the first row instead of a blank one.
        const asRows = (candidate: unknown): readonly string[] | undefined =>
          Array.isArray(candidate) ? candidate.filter((entry): entry is string => typeof entry === "string")
            : typeof candidate === "string" ? [candidate] : undefined;
        const entries = Array.isArray(draftValue) ? draftValue
          : (field.sensitive ? undefined : asRows(savedValue) ?? asRows(field.default)) ?? [""];
        const rowsIn = (previous: Draft): readonly string[] => {
          const previousValue = ownValue(previous, key);
          return Array.isArray(previousValue) ? previousValue : entries;
        };
        const inputId = `plugin-setting-${key}`;
        const descriptionId = `${inputId}-description`;
        return <div className="plugin-settings-field" key={key}>
          <label htmlFor={inputId}>{field.title}{field.required && <span className="plugin-settings-required" aria-label="required"> *</span>}{current.needsSetup.includes(key) && <span className="plugin-settings-needs-setup">Needs setup</span>}</label>
          <p id={descriptionId}>{field.description}</p>
          {field.type === "boolean" && (field.sensitive || booleanUnset) ?
            <div className="plugin-settings-boolean-choices" role="group" aria-describedby={descriptionId}>
              <label><input id={inputId} type="radio" name={inputId} aria-label="True" checked={draftValue === true} disabled={busy} onChange={() => { setDraft(previous => ({ ...previous, [key]: true })); setSaved(false); }} />True</label>
              <label><input type="radio" name={inputId} aria-label="False" checked={draftValue === false} disabled={busy} onChange={() => { setDraft(previous => ({ ...previous, [key]: false })); setSaved(false); }} />False</label>
              {!field.sensitive && draftValue === undefined && <span className="plugin-settings-unset">Not chosen</span>}
            </div> :
          field.type === "boolean" ?
            <input id={inputId} type="checkbox" checked={value === true} disabled={busy} aria-describedby={descriptionId} onChange={(event) => { setDraft(previous => ({ ...previous, [key]: event.target.checked })); setSaved(false); }} /> :
            field.multiple && field.type === "string" ?
              <div className="plugin-settings-array-list">
                {entries.map((entry, index) =>
                  <div className="plugin-settings-array-row" key={index}>
                    <input id={index === 0 ? inputId : undefined} type={field.sensitive ? "password" : "text"} value={entry} disabled={busy} autoComplete={field.sensitive ? "off" : undefined}
                      aria-label={`${field.title} value ${index + 1}`} aria-describedby={descriptionId}
                      onChange={(event) => { const nextValue = event.target.value; setDraft(previous => { const next = [...rowsIn(previous)]; next[index] = nextValue; return { ...previous, [key]: next }; }); setSaved(false); }} />
                    <button type="button" className="plugin-secondary-button" aria-label={`Remove ${field.title} value ${index + 1}`} disabled={busy}
                      onClick={() => { setDraft(previous => ({ ...previous, [key]: rowsIn(previous).filter((_, row) => row !== index) })); setSaved(false); }}>Remove</button>
                  </div>)}
                <button id={entries.length === 0 ? inputId : undefined} type="button" className="plugin-secondary-button" disabled={busy} onClick={() => { setDraft(previous => ({ ...previous, [key]: [...rowsIn(previous), ""] })); setSaved(false); }}>Add value</button>
              </div> :
              <input id={inputId} type={field.sensitive ? "password" : field.type === "number" ? "number" : "text"}
                value={String(value)} disabled={busy} min={field.type === "number" ? field.min : undefined} max={field.type === "number" ? field.max : undefined} step={field.type === "number" ? "any" : undefined}
                autoComplete={field.sensitive ? "off" : undefined} placeholder={field.sensitive ? "Enter replacement" : field.type === "directory" ? "Directory path" : field.type === "file" ? "File path" : undefined}
                aria-describedby={descriptionId}
                onChange={(event) => { setDraft(previous => ({ ...previous, [key]: event.target.value })); setSaved(false); }} />}
          {field.sensitive && <span className="plugin-settings-set">{ownValue(current.sensitiveSet, key) === true ? "Set" : "Not set"}. {field.type === "boolean" ? "Choose" : "Enter"} a new value to replace it. Reset all settings to clear it.</span>}
        </div>;
      })}
      {error && <p className="plugin-settings-error" role="alert">{error}</p>}
      {saved && <p className="plugin-settings-saved" role="status">Saved. Reconnect the plugin server to apply changes.</p>}
      <div className="plugin-settings-actions"><button className="plugin-primary-button" type="submit" disabled={busy}>Save</button><button className="plugin-secondary-button" type="button" disabled={busy} onClick={() => void reset()}>Reset all settings</button></div>
    </form>
  </section>;
}
