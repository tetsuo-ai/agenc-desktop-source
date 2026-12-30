import { ModifiedSend, sendKeys } from "../sendShortcut.js";
import { useContext, useEffect, useRef, type ReactNode } from "react";
import sendIcon from "../../assets/icon-send.svg";
import microphoneIcon from "../../assets/icon-microphone-solid.svg";
import { getWhisperLastSpeechAt, getWhisperSpeechActive, useWhisperMode, type WhisperConfig, type WhisperPhase } from "../whisperMode.js";
import { drawWhisperWave, WAVE_HEIGHT, WAVE_WIDTH } from "../whisperWave.js";
import "./composer-action.css";

export interface ComposerActionProps {
  readonly running: boolean;
  readonly hasContent: boolean;
  readonly sendDisabled: boolean;
  readonly voiceDisabled: boolean;
  readonly typing: boolean;
  readonly whisperAvailable: boolean;
  readonly whisperPreparing: boolean;
  readonly onSend: () => void;
  readonly onStop: () => void;
  readonly onToggleWhisper: () => void;
  /**
   * The chat's look (timeline switch on): one round send button, a stop square
   * while a turn runs. Whisper is started from the header's own Whisper button
   * there, so the composer draws no microphone at rest; while Whisper starts
   * or listens, its animated capsule sits beside send and stops it. Absent:
   * the one shared action, exactly as before.
   */
  readonly look?: boolean;
}

/** The look's send arrow, drawn on a 16px grid. */
function SendArrow(): ReactNode {
  return (
    <svg className="composer-glyph" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M8 12.6V3.6M4.2 7.4 8 3.6l3.8 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Audio samples update this canvas, never the React render tree. */
function WhisperStop({ active, config, phase, preparing }: {
  readonly active: boolean;
  readonly config: WhisperConfig;
  readonly phase: WhisperPhase;
  readonly preparing: boolean;
}): ReactNode {
  const circle = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const refresh = useRef<(() => void) | null>(null);
  const current = useRef({ active, config, phase, preparing });
  current.current = { active, config, phase, preparing };

  useEffect(() => {
    const element = circle.current;
    const surface = canvas.current;
    if (!element || !surface) return;
    const wave = drawWhisperWave(element, surface, () => current.current, { active: getWhisperSpeechActive, lastAt: getWhisperLastSpeechAt });
    refresh.current = wave.refresh;
    return () => { refresh.current = null; wave.stop(); };
  }, []);
  useEffect(() => { refresh.current?.(); }, [active, config.waveStyle, config.intensity, phase, preparing]);

  return (
    <span className="composer-action-whisper-hover" aria-hidden="true">
      <span ref={circle} className="composer-action-whisper" data-active={active} data-speaking="false" data-wave-style={config.waveStyle}>
        <canvas ref={canvas} className="composer-action-whisper-wave" width={WAVE_WIDTH} height={WAVE_HEIGHT} />
        <span className="composer-action-whisper-square" />
      </span>
    </span>
  );
}

/** One stable action target; stopping capture always stays available. */
export function ComposerAction({ running, hasContent, sendDisabled, voiceDisabled, typing, whisperAvailable, whisperPreparing, onSend, onStop, onToggleWhisper, look = false }: ComposerActionProps): ReactNode {
  const modified = useContext(ModifiedSend);
  const sendTitle = modified ? "Send (" + sendKeys(true, window.agenc.platform).join("+") + ")" : "Send (Enter)";
  const whisper = useWhisperMode();
  const preparing = whisperPreparing || whisper.starting === true;
  const whisperActive = whisperAvailable && (preparing || (whisper.enabled && whisper.phase !== "paused"));
  if (look) {
    // Capture owns sending until it is stopped (Composer's send returns early),
    // so send rests while it runs, as the shared action did.
    const sendOff = !running && (whisperActive || sendDisabled || !hasContent);
    const stopLabel = preparing ? "Cancel starting Whisper" : "Stop Whisper";
    return (
      <>
        {whisperActive && (
          <button
            type="button"
            className="composer-action composer-mic"
            data-action="whisper-stop"
            aria-label={stopLabel}
            title={stopLabel}
            onMouseDown={event => event.preventDefault()}
            onClick={onToggleWhisper}
          >
            <span className="composer-action-visual" data-icon="whisper-stop" data-visible="true" aria-hidden="true">
              <WhisperStop active config={whisper.config} phase={whisper.phase} preparing={preparing} />
            </span>
          </button>
        )}
        <button
          type="button"
          className="send-btn composer-action composer-send"
          data-action={running ? "stop" : "send"}
          data-running={running}
          data-typing={typing && !running && !sendOff}
          aria-label={running ? "Stop response" : "Send message"}
          title={running ? "Stop turn" : sendTitle}
          disabled={sendOff}
          onMouseDown={event => event.preventDefault()}
          onClick={running ? onStop : onSend}
        >
          <span className="composer-action-visual" data-icon="send" data-visible={!running} aria-hidden="true">
            <SendArrow />
          </span>
          <span className="composer-action-visual" data-icon="stop" data-visible={running} aria-hidden="true">
            <span className="composer-send-stop" />
          </span>
        </button>
      </>
    );
  }
  const mode = whisperActive ? "whisper-stop" : running ? "stop" : hasContent || !whisperAvailable ? "send" : "voice";
  const label = mode === "whisper-stop" ? preparing ? "Cancel starting Whisper" : "Stop Whisper"
    : mode === "stop" ? "Stop response" : mode === "voice" ? "Start Whisper" : "Send message";
  const disabled = mode === "voice" ? voiceDisabled : mode === "send" ? sendDisabled || !hasContent : false;
  const onClick = mode === "whisper-stop" || mode === "voice" ? onToggleWhisper : mode === "stop" ? onStop : onSend;

  return (
    <button
      type="button"
      className="send-btn composer-action"
      data-action={mode}
      data-running={running}
      data-typing={typing && mode === "send" && !disabled}
      aria-label={label}
      title={mode === "stop" ? "Stop turn" : mode === "send" ? sendTitle : label}
      disabled={disabled}
      onMouseDown={event => event.preventDefault()}
      onClick={onClick}
    >
      <span className="composer-action-visual" data-icon="voice" data-visible={mode === "voice"} aria-hidden="true">
        <img className="composer-action-icon" src={microphoneIcon} width={20} height={20} alt="" draggable={false} />
      </span>
      <span className="composer-action-visual" data-icon="send" data-visible={mode === "send"} aria-hidden="true">
        <img className="composer-action-icon" src={sendIcon} width={20} height={20} alt="" draggable={false} />
      </span>
      <span className="composer-action-visual" data-icon="stop" data-visible={mode === "stop"} aria-hidden="true">
        <span className="composer-action-stop"><span className="composer-action-stop-square" /></span>
      </span>
      <span className="composer-action-visual" data-icon="whisper-stop" data-visible={mode === "whisper-stop"} aria-hidden="true">
        <WhisperStop active={whisperActive} config={whisper.config} phase={whisper.phase} preparing={preparing} />
      </span>
    </button>
  );
}
