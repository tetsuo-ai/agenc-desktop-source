# Whisper visual preview

This preview is for isolated design checks. It uses the actual Desktop React
renderer and the existing development mock bridge. It does not load Electron's
production preload/main, connect to Core, request a microphone, transcribe,
download models, call Google, or deploy anything.

## Run

In this worktree, run `npm run dev:whisper-preview`, then
`npm run preview:whisper-desktop`. The latter creates an independent temporary
Chromium profile and opens **AgenC · Whisper preview**. Only loopback port 5193
is allowed; permissions and new windows are denied. It does not affect the
other running Desktop instance. Close this preview window to end its process.

The local URL is
`http://127.0.0.1:5193/whisper-preview.html?whisperPreview=1`.

## Design

- New original wave SVG beside the terminal/browser header controls.
- The empty input shows a microphone. Text or attachments show Send, a normal
  response shows Stop, and Whisper shows its selected wave inside Stop.
- Whisper Stop is a 64 × 24px capsule within a transparent 82 × 44px target.
  A centered 10px white square stays legible in a dark pocket. Other actions keep
  44 × 44px targets, with a 26px normal response Stop circle. There is no sidebar voice row.
- Aurora is the default waveform; saved choices, including Tide and Signal, remain unchanged.
- Dedicated Whisper section in existing Desktop Settings.
- Model, language, waveform style and intensity preview preferences. The obsolete
  pause-on-silence switch is removed; its stored field remains backward compatible.
- Reduced-motion and background visibility support.
- Action states crossfade smoothly. The active wave moves gently in silence;
  native VAD speech adds energy and a smoothly settling heartbeat without restarting
  the wave clock at transcription changes. Reduced motion, hidden or offscreen
  controls, and stopping capture suspend animation.
- The scrollable session list and fixed profile menu remain independent of voice.
- The preview includes 28 synthetic pinned sessions for overflow QA. Append
  `&sidebar=compact` to the preview URL for the short sample list.

Only dedicated preview preferences are persisted. Enabled state is memory-only
and starts off on page reload. The native preview launcher initially toggles it
on to display the design. Ordinary app URLs do not show the preview controls.

## Verification

`npm run typecheck`, `npx vitest run tests/whisper-preview.test.ts`, and
`npm run test:whisper-preview` cover the store and isolated native UI.
Run native UI harnesses serially. The native script prints its capture directory.
The existing new-session draft is cleared when the full Settings view replaces
the composer; this preview does not change that existing app behavior. Its
pause/stop controls preserve the current draft without touching the input.

`tests/composer-action-behavior.test.ts` separately drives the actual speech
detector with synthetic audio to verify pulse continuity, transcription changes,
keyboard/pointer behavior, theme CSS ordering and reduced motion. It never opens
a real microphone or sends an external chat request.
