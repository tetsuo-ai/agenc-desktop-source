import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { setWhisperEnabled, updateWhisperConfig, useWhisperMode, isWhisperPreview, refreshWhisperStatus, installWhisperModel, sanitizeWhisperPrompt } from "../whisperMode.js";
import { WHISPER_WAVE_STYLES, type WhisperWaveStyle } from "../whisperWaveStyles.js";
import { WHISPER_LANGUAGES, WHISPER_MAX_PROMPT_CHARS, type WhisperLanguage } from "../../../shared/whisper.js";
import { WHISPER_MODEL_NAMES, formatWhisperSize, whisperModelBytes, whisperModelInstalled } from "../whisperDownload.js";
import { settingAttrs, settingRows, type SettingRow } from "../settingsSearch.js";
import { MarketTicker } from "./market/MarketTicker.js";
import { Select } from "./Select.js";
import { WhisperIcon, WhisperWave } from "./WhisperMode.js";
import { WhisperDownloadLine } from "./WhisperModelNote.js";
import { WhisperRecovery } from "./WhisperRecovery.js";
import "./whisper-settings.css";

const LANGUAGE_NAMES: Record<WhisperLanguage, string> = {
  auto: "Auto detect", en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian",
  pt: "Portuguese", nl: "Dutch", pl: "Polish", ru: "Russian", uk: "Ukrainian", zh: "Chinese",
  ja: "Japanese", ko: "Korean", ar: "Arabic", hi: "Hindi", tr: "Turkish",
};
const LEGACY_LANGUAGES: readonly WhisperLanguage[] = ["auto", "en", "es"];
const VOCABULARY_NOTE = `Up to ${WHISPER_MAX_PROMPT_CHARS} characters. Saved when you leave this field.`;

/** Settings > Whisper, for the settings search (settingsSearch.ts). */
export const WHISPER_ROWS = settingRows("whisper", {
  model: { name: "Speech model", desc: "Downloads once and runs on this computer. Your chat model stays unchanged.", also: ["download", "base", "small"] },
  waveform: { name: "Waveform", desc: "The wave shown while Whisper listens.", also: ["wave style", "aurora"] },
  intensity: { name: "Intensity", desc: "Set how much the ambient wave moves.", also: ["wave"] },
  mode: { name: "Send after a pause", desc: "Start with the Whisper button at the top right of a chat. Each phrase is sent after the silence delay below.", also: ["whisper mode", "microphone", "automatic"] },
  silenceDelay: { name: "Silence delay", desc: "How long to wait after speech before sending a phrase.", also: ["pause", "seconds"] },
  sensitivity: { name: "Microphone sensitivity", desc: "High responds to quieter speech; low ignores more background sound.", also: ["noise"] },
  engine: { name: "Local engine", desc: "whisper.cpp turns speech into text on this computer.", also: ["whisper.cpp"] },
  language: { name: "Spoken language", desc: "The language you speak, including when translating to English." },
  output: { name: "Output language", desc: "Keep the spoken language, or translate speech into English.", also: ["translate", "translation"] },
  vocabulary: { name: "Vocabulary hints", desc: "Names and terms only, never secrets. Visible to local process tools during transcription.", also: ["words", "terms", "names"] },
  acceleration: { name: "Acceleration", desc: "Let whisper.cpp choose available hardware, or use only the CPU.", also: ["gpu", "cpu", "hardware"] },
});

function WhisperRow({ setting, title, description, children }: {
  readonly setting: SettingRow;
  /** In place of the row's own label and description, for one that follows its state. */
  readonly title?: string;
  readonly description?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return <div className="setting-row" {...settingAttrs(setting)}>
    <div className="setting-text">
      <div className="setting-title">{title ?? setting.name}</div>
      <div className="setting-desc">{description ?? setting.desc}</div>
    </div>
    <div className="setting-control">{children}</div>
  </div>;
}

function WhisperSwitch({ label, checked, onChange }: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (value: boolean) => void;
}): ReactNode {
  return <button type="button" className={`switch whisper-settings-switch${checked ? " on" : ""}`}
    role="switch" aria-label={label} aria-checked={checked} onClick={() => onChange(!checked)}>
    <span className="knob" />
  </button>;
}

function EngineOption({ supported, wide = false, children }: {
  readonly supported: boolean;
  readonly wide?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  return <fieldset className={`whisper-settings-option${wide ? " whisper-settings-option--wide" : ""}`}
    disabled={!supported}>{children}</fieldset>;
}

/**
 * The speech model: setup never downloads it, so this row is where it comes
 * from. It names the size before the download, shows the download while it
 * runs, and says plainly when it failed.
 */
function SpeechModelRow({ preview }: { readonly preview: boolean }): ReactNode {
  const { config, status, checking, installing, download, downloadError } = useWhisperMode();
  const name = WHISPER_MODEL_NAMES[config.model];
  const bytes = whisperModelBytes(status, config.model);
  const installed = whisperModelInstalled(status, config.model);
  const inFlight = installing === true && download !== null && download !== undefined ? download : null;
  const failed = downloadError !== null && downloadError !== undefined;
  const engineDown = status !== null && status !== undefined && !status.available;
  const description: ReactNode = preview ? "Preview selection. No model is downloaded."
    : inFlight !== null ? <WhisperDownloadLine download={inFlight} />
    : failed ? <span className="whisper-settings-error" role="alert">{downloadError}</span>
    : status === null || status === undefined ? checking ? <MarketTicker className="whisper-ticker" text="checking for the speech model" /> : "Refresh to check for the speech model."
    : engineDown ? "Needs the local engine below."
    : installed ? `Downloaded${bytes === null ? "" : `, ${formatWhisperSize(bytes)}`}. It runs on this computer. Your chat model stays unchanged.`
    : `Not downloaded yet.${bytes === null ? "" : ` ${name} is ${formatWhisperSize(bytes)}.`} It downloads once and runs on this computer.`;
  return <WhisperRow setting={WHISPER_ROWS.model} description={description}>
    <div className="whisper-settings-engine-control">
      <Select ariaLabel="Whisper model" value={config.model} disabled={inFlight !== null}
        options={[{ value: "base", label: "Base" }, { value: "small", label: "Small" }]}
        onChange={(model) => { if (model === "base" || model === "small") updateWhisperConfig({ model }); }} />
      {!preview && !installed && inFlight === null && <button type="button" className="btn-secondary"
        disabled={checking === true || !status?.available} onClick={installWhisperModel}>
        {failed ? "Try again" : "Download"}
      </button>}
    </div>
  </WhisperRow>;
}

export function WhisperSettings(): ReactNode {
  const id = useId();
  const { enabled, config, status, checking, installing } = useWhisperMode();
  const preview = isWhisperPreview();
  const optionsSupported = preview || status?.optionsVersion === 1;
  const [promptDraft, setPromptDraft] = useState(config.prompt);
  const [hoveredWave, setHoveredWave] = useState<WhisperWaveStyle | null>(null);
  const [focusedWave, setFocusedWave] = useState<WhisperWaveStyle | null>(null);
  const waveButtons = useRef<(HTMLButtonElement | null)[]>([]);
  // Counted as maxLength counts, in UTF-16 units. An input method can run past
  // the maximum until its text is committed, so the count stops at zero.
  const promptLeft = Math.max(0, WHISPER_MAX_PROMPT_CHARS - promptDraft.length);
  const languages = optionsSupported ? WHISPER_LANGUAGES : LEGACY_LANGUAGES;
  // Preserve the label for a saved unsupported choice, while still letting the
  // user select one of the older engine's supported languages to recover.
  const visibleLanguages = languages.includes(config.language) ? languages : [config.language, ...languages];
  const incompatibleOptions = !LEGACY_LANGUAGES.includes(config.language) || config.task !== "transcribe"
    || config.compute !== "auto" || config.prompt !== "";
  useEffect(refreshWhisperStatus, []);
  useEffect(() => { setPromptDraft(config.prompt); }, [config.prompt]);

  return <section className="whisper-settings" aria-labelledby={`${id}-heading`}>
    <h1 className="settings-heading" id={`${id}-heading`}>Whisper</h1>
    <div className="whisper-settings-intro">
      <div className="whisper-settings-intro-copy">
        <span className="whisper-settings-symbol"><WhisperIcon size={22} /></span>
        <p>{preview ? "An ambient voice interface for your workspace." : "Speak naturally. Whisper writes to your chat."}</p>
      </div>
    </div>
    <p className="whisper-settings-notice">{preview ? "Design preview. Microphone and transcription are not connected." : "Audio stays on this computer. Transcribed text is sent to your chat model."}</p>
    <WhisperRecovery />

    {/* First, because voice cannot start without it and setup does not download it. */}
    <div className="settings-group whisper-settings-model">
      <SpeechModelRow preview={preview} />
    </div>

    <div className="settings-group-label">Waveform</div>
    <div className="whisper-wave-selector" role="radiogroup" aria-label="Whisper wave style" {...settingAttrs(WHISPER_ROWS.waveform)}>
      {WHISPER_WAVE_STYLES.map((style, index) => {
        const selected = config.waveStyle === style.id;
        return <button key={style.id} type="button" className="whisper-wave-choice"
          ref={element => { waveButtons.current[index] = element; }}
          role="radio" aria-checked={selected} aria-label={style.label}
          data-wave-style={style.id} tabIndex={selected ? 0 : -1} title={style.description}
          onClick={() => updateWhisperConfig({ waveStyle: style.id })}
          onMouseEnter={() => setHoveredWave(style.id)} onMouseLeave={() => setHoveredWave(null)}
          onFocus={() => setFocusedWave(style.id)} onBlur={() => setFocusedWave(null)}
          onKeyDown={event => {
            const last = WHISPER_WAVE_STYLES.length - 1;
            let next: number;
            switch (event.key) {
              case "ArrowRight": case "ArrowDown": next = (index + 1) % (last + 1); break;
              case "ArrowLeft": case "ArrowUp": next = (index + last) % (last + 1); break;
              case "Home": next = 0; break;
              case "End": next = last; break;
              default: return;
            }
            event.preventDefault();
            updateWhisperConfig({ waveStyle: WHISPER_WAVE_STYLES[next]!.id });
            waveButtons.current[next]?.focus();
          }}>
          <WhisperWave waveStyle={style.id} phase="listening" intensity={config.intensity} compact
            animated={selected || hoveredWave === style.id || focusedWave === style.id} />
          <span className="whisper-wave-choice-label">{style.label}</span>
          <svg className="whisper-wave-choice-check" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>;
      })}
    </div>
    <div className="settings-group">
      <WhisperRow setting={WHISPER_ROWS.intensity}>
        <Select ariaLabel="Whisper waveform intensity" value={config.intensity}
          options={[{ value: "subtle", label: "Subtle" }, { value: "balanced", label: "Balanced" }, { value: "expressive", label: "Expressive" }]}
          onChange={(intensity) => {
            if (intensity === "subtle" || intensity === "balanced" || intensity === "expressive") updateWhisperConfig({ intensity });
          }} />
      </WhisperRow>
    </div>

    <div className="settings-group-label">Whisper mode</div>
    <div className="settings-group">
      {preview ? <WhisperRow setting={WHISPER_ROWS.mode} title="Enable Whisper mode" description="Show the ambient voice interface in this window.">
        <WhisperSwitch label="Enable Whisper mode" checked={enabled} onChange={setWhisperEnabled} />
      </WhisperRow> : <WhisperRow setting={WHISPER_ROWS.mode}>
        <span className="setting-value">Automatic</span>
      </WhisperRow>}
      <WhisperRow setting={WHISPER_ROWS.silenceDelay}>
        <Select ariaLabel="Whisper silence delay" value={String(config.silenceDelay)}
          options={[{ value: "800", label: "0.8 seconds" }, { value: "1200", label: "1.2 seconds" }, { value: "2000", label: "2 seconds" }]}
          onChange={value => {
            const silenceDelay = Number(value);
            if (silenceDelay === 800 || silenceDelay === 1200 || silenceDelay === 2000) updateWhisperConfig({ silenceDelay });
          }} />
      </WhisperRow>
      <WhisperRow setting={WHISPER_ROWS.sensitivity}>
        <Select ariaLabel="Whisper microphone sensitivity" value={config.sensitivity}
          options={[{ value: "low", label: "Low" }, { value: "normal", label: "Normal" }, { value: "high", label: "High" }]}
          onChange={sensitivity => {
            if (sensitivity === "low" || sensitivity === "normal" || sensitivity === "high") updateWhisperConfig({ sensitivity });
          }} />
      </WhisperRow>
    </div>

    <div className="settings-group-label">Transcription</div>
    <div className="settings-group">
      <WhisperRow setting={WHISPER_ROWS.engine} description={preview ? "Engine selected for this design preview." : checking ? <MarketTicker className="whisper-ticker" text="checking the local engine" /> : status?.available ? "Ready on this computer." : status?.reason ?? "Refresh to check the local speech engine."}>
        <div className="whisper-settings-engine-control">
          <span className="setting-value whisper-settings-engine">whisper.cpp</span>
          {!preview && <button className="btn-secondary" onClick={refreshWhisperStatus} disabled={checking || installing}>Refresh</button>}
        </div>
      </WhisperRow>
      <WhisperRow setting={WHISPER_ROWS.language}>
        <div className="whisper-settings-language">
        <Select ariaLabel="Whisper language" value={config.language}
          options={visibleLanguages.map(language => ({ value: language, label: LANGUAGE_NAMES[language] }))}
          onChange={(language) => {
            if ((languages as readonly string[]).includes(language)) updateWhisperConfig({ language: language as WhisperLanguage });
          }} />
        </div>
      </WhisperRow>
      <WhisperRow setting={WHISPER_ROWS.output}>
        <EngineOption supported={optionsSupported} wide>
          <Select ariaLabel="Whisper output language" value={config.task}
            options={[{ value: "transcribe", label: "Keep original language" }, { value: "translate", label: "Translate to English" }]}
            onChange={task => { if (task === "transcribe" || task === "translate") updateWhisperConfig({ task }); }} />
        </EngineOption>
      </WhisperRow>
      <WhisperRow setting={WHISPER_ROWS.vocabulary}>
        <EngineOption supported={optionsSupported} wide>
          <input type="text" aria-label="Whisper vocabulary hints" maxLength={WHISPER_MAX_PROMPT_CHARS}
            value={promptDraft} placeholder="Names, acronyms, specialist terms"
            title={VOCABULARY_NOTE} aria-describedby={`${id}-vocabulary-left ${id}-vocabulary-note`}
            onChange={event => setPromptDraft(event.target.value.replace(/[\u0000-\u001f\u007f]/gu, " "))}
            onBlur={() => {
              const prompt = sanitizeWhisperPrompt(promptDraft);
              setPromptDraft(prompt);
              if (optionsSupported) updateWhisperConfig({ prompt });
            }} />
          <small id={`${id}-vocabulary-left`} className="whisper-settings-vocabulary-left">{promptLeft} {promptLeft === 1 ? "character" : "characters"} left</small>
          {/* A description replaces the title for screen readers, so the note is named too. */}
          <span id={`${id}-vocabulary-note`} hidden>{VOCABULARY_NOTE}</span>
        </EngineOption>
      </WhisperRow>
      <WhisperRow setting={WHISPER_ROWS.acceleration}>
        <EngineOption supported={optionsSupported}>
          <Select ariaLabel="Whisper acceleration" value={config.compute}
            options={[{ value: "auto", label: "Auto" }, { value: "cpu", label: "CPU only" }]}
            onChange={compute => { if (compute === "auto" || compute === "cpu") updateWhisperConfig({ compute }); }} />
        </EngineOption>
      </WhisperRow>
    </div>
    {!preview && status && !optionsSupported && <div className="whisper-settings-compatibility" role="status">
      <p>Update Core for more languages, translation, vocabulary hints, and acceleration controls.</p>
      {incompatibleOptions && <button type="button" className="btn-secondary" onClick={() => updateWhisperConfig({
        language: LEGACY_LANGUAGES.includes(config.language) ? config.language : "auto", task: "transcribe", compute: "auto", prompt: "",
      })}>Use compatible settings</button>}
    </div>}

    <p className="whisper-settings-footnote">{preview ? "Preferences stay in this preview. Whisper mode starts off when the window reloads." : "The microphone stops when you leave the chat or hide the window, and stays off after a reload. Your waveform preference is remembered."}</p>
  </section>;
}
