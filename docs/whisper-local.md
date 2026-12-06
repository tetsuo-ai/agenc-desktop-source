# Whisper mode

Whisper is an explicitly activated voice-to-chat mode. The empty message input
shows a microphone; active capture shows a 64 × 24px capsule with the selected
waveform and a centered 10px white Stop square in a dark pocket. Its transparent
clickable target is 82 × 44px. Microphone, Send, and normal response Stop retain
44 × 44px targets; the normal Stop circle remains 26px. The retired sidebar
waveform and voice-note recorder are not shown.

## User behavior

- Activate the microphone in the message input, or the Whisper toolbar icon. On
  welcome, it first prepares an idle conversation with the selected workspace,
  provider, model and permissions, without sending an initial prompt. Capture
  starts only after that exact conversation is available and bound. It is never
  restored as active after reload. An unavailable engine is reported before
  microphone access. A speech model that is not downloaded yet is not an error:
  nothing listens and no conversation is made for it; a note above the message
  input says Whisper needs the model (with its size) and offers Download, Whisper
  settings and Dismiss. Download shows the app's ticker words, a bar and the
  megabytes so far; when it finishes the note says the model is ready and offers
  Start listening. The microphone never starts by itself after a download.
- Starting from welcome preserves unsent text and committed attachments in the
  new conversation. Finish or cancel any active recording or attachment operation
  first. A second click, navigation, configuration change, lost connection, or
  hidden window cancels startup. An already-dispatched creation can leave an idle
  session in the sidebar, but it never starts capture after cancellation.
- The active wave moves gently even in silence. Speech detected by the existing
  VAD adds energy and a heartbeat, which settles smoothly after speech without
  stopping the ambient wave or resetting its clock during transcription. Action
  changes use a short crossfade. Reduced motion, a hidden or offscreen control,
  and stopping capture suspend animation. After 1.2 seconds of silence, the
  finished phrase is transcribed on this computer and submitted automatically
  through the normal chat admission/queue path. Your typed draft is not touched.
  Settings can change the pause from the default 1.2 seconds to 0.8 or 2 seconds.
- Pause/off, changing conversation, reconnecting Core, leaving the chat, hiding the window, and
  window teardown release the microphone and discard unfinished audio. Pending
  transcription cannot be delivered into another conversation.
- The controller processes one transcription at a time with at most three queued
  audio segments. Long utterances are split at a 20-second ceiling. Excess work
  pauses listening with an error rather than growing an unbounded recording queue.
- If chat admission refuses a finished transcript, it is retained in memory in
  Whisper Settings. Copy or explicitly discard it before resuming. Sends are not
  retried automatically. Ordinary chat delivery failures use the existing chat UI.
- Settings offers Base/Small multilingual models, automatic detection or 16
  source languages, model installation, status, and waveform preferences. Opening settings
  stops capture; activate it again from the conversation toolbar.

## Wave styles

Settings → Whisper → Waveform offers five compact animated choices: Aurora
(the original violet/cyan waves), Tide (blue/teal ribbons), Ember (warm pointed
pulses), Prism (pink/violet intertwined strands), and Signal (green equalizer
bars). The selected style appears inside the composer Stop control.
The decorative wave in the Settings header is removed.

Style and intensity preferences are local to this Desktop profile. Fresh,
missing or invalid waveform preferences default to Aurora; explicit saved choices,
including Tide and Signal, remain unchanged. The old `pauseOnSilence` storage field
is still accepted for compatibility but does not stop the active composer's ambient
wave; its obsolete Settings switch has been removed. Previews are synthetic and never
start a microphone, download, transcription, or chat request. Only selected,
hovered, or focused thumbnails animate. Animation pauses offscreen and when the
document is hidden, and respects reduced motion. Arrow keys, Home, and End select
styles within the keyboard-accessible group.

## Transcription options

The new Core advertises `optionsVersion: 1`. Desktop keeps legacy transcription
working with older Core defaults, but prevents capture with unsupported saved
options instead of silently ignoring the user's choice.

- **Task:** keep the source language (default), or translate speech to English.
  Translation is English-only; this is not a general multilingual chat LLM.
- **Vocabulary hints:** up to 500 characters of names or specialist terms, passed
  as one `--prompt` argument to whisper.cpp. These are recognition hints, not a
  chat instruction or a guarantee of spelling. Control characters are rejected.
  Hints are stored in the local Desktop profile and appear in the engine's
  process arguments during inference, which local process/diagnostic tools may
  expose. Do not enter passwords, tokens, or other confidential text. The current
  CLI has no private prompt-input channel; a native-library integration would be
  needed to remove this limitation.
- **Compute:** automatic native backend selection (default), or CPU only via
  `--no-gpu`. Automatic does not guarantee GPU availability on every installation.
- **Send delay:** 0.8, 1.2 (default), or 2 seconds of quiet after speech.
- **Microphone sensitivity:** low, normal (default), or high energy thresholds.
  This adjusts the existing local recorder; it is not whisper.cpp's separate
  Silero VAD model and downloads no additional weights.

Changing recording or transcription options stops capture and invalidates pending
audio. Waveform-only preferences do not change the chat or transcription model.
The CLI-backed options are documented in the
[upstream whisper.cpp CLI](https://github.com/ggml-org/whisper.cpp/tree/v1.9.2/examples/cli).

Audio stays local and is not saved in the Desktop profile. **Transcribed text is
sent to the selected chat model**, which may be a cloud provider. Whisper does
not change the provider, model, permissions, or tool-approval policy of a session.

## Runtime boundary

`whisperCapture.ts` acquires a microphone only on explicit activation and uses an
AudioWorklet. Pure DSP resamples mono PCM to 16kHz, detects speech/silence, keeps a
200ms pre-roll, and emits bounded PCM16 WAV. No Web Speech cloud API, FFmpeg,
MediaRecorder codec conversion, or Gemini credentials are used.

`whisperController.ts` freezes the conversation key for each activation, invalidates
async results after cancellation, and sends normal text without replacing the
composer. The native `window.agenc.whisper` bridge validates the full canonical WAV,
accepts no paths/URLs/commands, binds cancellation to the registered native frame,
and opens dedicated non-autostart Core connections. Inference does not share the
daemon's serialized chat/control connection.

Core implements `audio.whisper.status`, `audio.whisper.install`, and
`audio.whisper.transcribe`. It validates again, verifies pinned model SHA256
digests, runs the configured host engine, limits output/time/concurrency, and
removes private temporary audio on success, failure, or cancellation. A missing or
older Core produces a useful unavailable state.

## Included engine and one-click model setup

The distribution pipeline now includes a pinned **whisper.cpp 1.9.2 engine**
outside ASAR at `agenc-whisper/bin/whisper-cli`. Users do not install Homebrew,
compile C++, or select an executable. Settings → Whisper → **Download** (the
first row of the section) installs only the selected speech model, and names its
size first. Core verifies pinned size and SHA256 before placing it atomically
under `<AGENC_HOME>/whisper`. Base is about 148 MB (141 MB as Settings counts,
2^20 bytes); Small about 488 MB. Setup never downloads a model: first run waits
for Core only, and no model is downloaded at startup. The model comes from
Settings or from the note voice input shows when it is missing. No Google model
or runtime is included. These speech models never replace the chat model.

`audio.whisper.install` answers only once the model is verified. While it runs,
Desktop main watches the size of Core's `.download-<uuid>.partial` file in that
directory (names and sizes only, never contents) and sends the byte count, and
nothing else, on `agenc:whisper:installProgress` to the window that asked.
Settings and the note use it to fill their bar and show how many MB have arrived
(`whisperController.ts` keeps the count, `whisperDownload.ts` words it). A
download that never appears there reports no numbers; the line then says it is
downloading and shows no count. No new bytes for 15 seconds after a first count
reads "download stalled, still waiting".

The watch follows exactly one file: the first partial file that appears after
the request, pinned by identity. Files already there, any other file, and a
second file that appears at the same moment are ignored. The directory must be
a real directory, not a link, and is pinned by identity too; if it or the
followed file is replaced or goes away, the watch ends. It also ends as soon as
the window closes, crashes or navigates away, or the install times out. Core
reporting progress on the install call itself would make all of this
unnecessary, and is the planned follow-up.

Desktop launches its bundled Core with the verified, absolute engine path.
This override exists only in main-process Core launch environments; it does not
alter the terminal PATH, session environment, permissions, or external daemons.
An already-running external Core retains its own environment. If it cannot find
an engine, Settings explains that it must use Desktop's bundled Core. Desktop
does not restart an external daemon or silently grant it new capabilities.

A missing/corrupt engine produces a repair/reinstall message, blocks speech RPCs,
and sets a fail-closed Core sentinel to prevent fallback to a host executable.
Engine-specific unavailability does not intentionally disable chat. An invalid
containing-app signature still fails the independent Core trust check and can
prevent Core startup until the app is repaired; that check is never bypassed.
Development checkouts retain the explicit host
`AGENC_WHISPER_CLI`/installed-engine workflow for local development only.

### Verified native build and signing boundary

`packaging/whisper-source.json` pins the official repository, commit, archive
SHA256, and minimum macOS version. `scripts/build-whisper-engine.mjs` checks a
bounded source archive before extracting it, builds static whisper/ggml with
embedded Metal on macOS, and rejects non-system dynamic library dependencies.
The artifact includes upstream MIT, compiled third-party, and OpenAI Whisper
model license notices. Private
repository visibility does not remove redistribution license obligations.

Build on the **native OS and architecture** of each target:

```sh
npm run whisper-engine:build
npm run test:whisper-packaging
```

Artifacts are ignored under `build/whisper-engine-artifacts/<platform>-<arch>`.
`--artifacts-dir` or the build-time `AGENC_WHISPER_ENGINE_ARTIFACTS_DIR` selects
another trusted build directory. `whisper-engine:ensure` reuses an artifact only
after full verification; corrupt/existing build outputs are never overwritten.
Supported build targets are darwin-arm64, darwin-x64, and linux-x64. A two-target
`dist:mac` requires the other architecture's artifact from its native build host;
it never hides a cross-compile or Rosetta fallback. Windows is not configured.

`afterPack` stages the engine after the verified Core runtime and before nested
macOS signing. It rejects missing, wrong-architecture, linked, modified, or unsafe
artifacts. The engine manifest records **pre-sign** byte digests. After signing,
macOS validates the enclosing app and nested executable signatures plus native
architecture and unchanged notice hashes; it must not compare the rewritten
Mach-O file against its pre-sign byte digest. Linux verifies all file hashes.
Microphone entitlements and the purpose string are included, but actual capture
still requires explicit activation and OS consent.

The separate Core source pin now includes Whisper. Build that exact clean Core
revision, attest it with `private-core:attest`, fetch the unchanged official
release-pinned base runtime, and supply `AGENC_CORE_RUNTIME_SOURCE_DIR` to the
packager. Existing source/dependency/attestation checks remain mandatory. A local
ad-hoc signed test is not Developer ID signing, notarization, or a public release.

## Verification

```sh
npm run typecheck
npx vitest run tests/whisper-preview.test.ts tests/whisper-controller.test.ts \
  tests/whisper-audio.test.ts tests/whisper-capture.test.ts \
  tests/whisper-worklet.test.ts tests/whisper-bridge.test.ts tests/whisper-ipc.test.ts
npm run build
```

Keep native Electron checks serial. The design-only preview and its harness remain
available, deny microphone access, and simulate waves only:

```sh
npm run dev:whisper-preview
npm run test:whisper-preview
```

`tests/whisper-wave-styles.test.ts` verifies bounded geometry and the original
Aurora shape. `tests/whisper-wave-selector-behavior.test.ts` runs the actual
Settings and standalone waveform components in a separate Electron profile to check selection,
persistence, keyboard navigation, animation, reduced motion, and narrow/wide
light/dark/glass layouts. It denies permissions and external requests, and asserts
that preview interactions make no microphone, transcription, or chat calls.

The native smoke requires an explicitly isolated, already-running test Core home.
It sends the installed upstream JFK fixture through the production preload, IPC,
SDK, daemon, and engine, without a microphone or chat. Model download is forbidden
unless `AGENC_WHISPER_TEST_ALLOW_INSTALL=1` is supplied explicitly.

```sh
AGENC_WHISPER_TEST_HOME=/private/tmp/agenc-whisper-... \
  npx electron scripts/check-whisper-native.cjs
```

Add `--advanced-options` to exercise CPU-only inference, vocabulary hints and the
English-translation flag through the real preload/IPC/Core path. The upstream
English fixture checks option execution, not cross-language translation quality.

`scripts/check-whisper-desktop.cjs` exercises the real built Desktop, real
AudioWorklet, silence boundary, engine and auto-send. It uses a **Web Audio
fixture-backed MediaStream** with hardware permissions denied and requires a Core configured with the repository's loopback
mock chat provider. It must never be pointed at a user's normal Core home.

`tests/whisper-new-session-behavior.test.ts` runs the actual App in an isolated
Electron profile with fake IPC and synthetic audio devices. It covers welcome
startup, two ordinary voice messages, draft handoff, delayed snapshots, rejected
creation, and cancellation races. This is not a hardware-microphone test.

`scripts/launch-whisper-local.cjs` opens a separate real Desktop with a new profile
against that same explicit temporary Core. It takes `AGENC_WHISPER_TEST_HOME` and
`AGENC_WHISPER_TEST_BIN` (absolute Core executable), leaves the microphone off, and
does not copy credentials or user sessions. The other running app is untouched.

The E2E fixture's `local-pipeline-model` is a **mock chat model**, not a Whisper
model. Do not leave that fixture selected when handing the interactive app back
to a user. Restore the intended chat provider/model pair in the isolated Core and
open a fresh isolated Desktop profile so saved fixture defaults cannot override
it. Preserve the previous profile and do not copy credentials from another app.
A configured chat model still needs its own credentials before it can answer.
Whisper Base/Small belong only to Settings → Whisper and must never update chat
defaults, active-session model identity, or the primary model selector.

## Local verification, 8 September 2026

- Desktop typechecks and production Desktop/remote builds passed.
- Full Desktop suite: 1,991 passed, two opt-in Core roundtrips skipped, one static
  sidebar class-string assertion needed updating for Whisper's conditional class.
  That assertion and all 31 sidebar tests passed after the update. The focused
  Whisper/sidebar rerun passed 151 tests; the additional error-copy test also passed.
- Core: 91 focused protocol/service/dispatcher/regression tests, both typechecks,
  generated-SDK parity, production build, and real-engine/silence checks passed.
- Real sandboxed Electron preload → IPC → SDK → isolated Core → whisper.cpp smoke
  passed. It installed the pinned Base model, transcribed the upstream fixture,
  closed all three dedicated connections and created no Desktop audio files.
- Full built Desktop E2E passed with a fixture-backed Web Audio stream and the
  local mock chat provider: speech → silence → transcription → automatic normal
  chat submission → mock reply. The typed draft survived and the audio stream
  was released. Hardware microphone permissions stayed denied during this test.
- The final independent Desktop was reopened without the fixture stream. Settings
  reports the real local engine and Base model ready. Microphone starts off.

Physical microphone behavior on the user's hardware, a real chat provider, Small
model inference, and signed/platform distribution remain unverified here. These
results do not imply a deployment, PR merge, or shipped native engine bundle.

### Expanded settings verification, 8 September 2026

- Full Desktop suite: **2,056 passed, two opt-in tests skipped**, across 221 files.
  Runtime/renderer typechecks and Desktop/remote production builds passed.
- Updated Core: **123 focused tests passed**, both typechecks, generated SDK
  parity and production build passed.
- The actual sandboxed native smoke passed with `--advanced-options`: installed
  Base, CPU-only, translation flag and vocabulary hints on the 11-second upstream
  English fixture. Inference took about 1.1 seconds on this test machine; no model
  download, hardware microphone access, external renderer request or chat send.
- The expanded isolated visual harness passed setting changes/persistence,
  scrollable settings, dropdown bounds, dark/glass/light themes, compact sidebar
  waves, reduced motion and unchanged typed drafts. The separate interactive
  Desktop retains Grok 4.6 as its chat model and Base only for speech recognition.
- Cross-language translation quality and physical microphone behavior remain
  separate acceptance checks; passing the English fixture does not establish them.

## Included-engine verification, 9 September 2026

- Built and staged a real darwin-arm64 app at
  `dist/whisper-bundled-local-v2-20260909/mac-arm64/AgenC.app`, with the unchanged
  official Core base plus attested Whisper source `1c528fa5690a5be51a9f263c4017c574b124d3fc`.
- Native whisper.cpp is approximately 3.3 MB, static whisper/ggml with embedded
  Metal, and links only eight Apple system libraries/frameworks. The engine
  artifact contains no model weights. Engine, utility and model notices ship.
- The app and nested engine passed deep/strict **ad-hoc local signature** checks.
  Both main-app and renderer-helper signatures include audio-input permission.
- The packaged smoke passed from an empty private Core home using bundled Node,
  bundled Core and bundled Whisper with `PATH=/usr/bin:/bin`: engine ready → no
  models installed → explicit Base download → verified installed state → real
  pinned-fixture transcription. A separate default/status-only smoke passed with
  zero downloads. No microphone, chat provider or normal session was used.
- 88 packaging/contract tests and Desktop typechecks passed. The complete
  Desktop run passed 2,073 tests with two opt-in skips, and exposed 27 failures
  because two older CLI mocks lacked the new diagnostic export. Both mocks were
  updated; all 178 targeted rerun tests passed, including those 27 and Whisper
  engine/routing/bridge/settings/model-isolation coverage. No unresolved failures
  from that run remain. Core's clean source passed 111 focused tests and both
  typechecks before attestation.
- The separate development Desktop was refreshed and visually checked in
  Settings → Whisper, with its existing Base model ready and microphone off.
  It remains a development instance; it is not the newly packaged app.

Reproduce the packaged checks after signing a native local build:

```sh
npm run verify:whisper:mac -- --resources /absolute/AgenC.app/Contents/Resources
npm run verify:whisper:mac -- --resources /absolute/AgenC.app/Contents/Resources \
  --install-model --fixture /absolute/pinned-whisper-source/samples/jfk.wav
```

The fixture file must match the pinned upstream SHA256. The smoke downloads only
with the explicit flag, isolates Core state/cache, and cleans up its own child
and temporary data. Physical microphone and real-provider voice-to-chat remain
acceptance checks. macOS x64/Linux targets were not built here. Developer ID
signing, notarization, installation on a clean end-user machine, and publication
remain release gates; no production deployment is implied by these results.

## Merge validation, 9 September 2026

Desktop's Core and protocol pins now identify merged Core commit
`cc37274aec02238c53a1d7ce5157144cb05583e2` (Core PR #2346). The canonical
Whisper schemas remain an internal extension, not part of the public or remote
browser method list.

- 269 focused tests and 90 packaging/workflow tests passed; both TypeScript
  checks and Desktop/remote production builds passed.
- The complete Desktop suite passed 2,272 tests, with two existing opt-in generic
  Core roundtrips skipped. One native UI geometry assertion exposed CSS-mock zoom
  and fractional-pixel rounding at the new 13px default; the corrected native
  Electron harness passed without changing production CSS or its exact CSS gap
  and button-size requirements.
- Capture is bound to session and connection generation. Regression tests cover
  cancellation before audio dispatch and before text submission, and native
  session tests stop capture on observer invalidation without automatic restart.
- The real built Desktop passed fixture-backed AudioWorklet → silence detection
  → IPC/SDK → merged Core → bundled whisper.cpp → automatic chat → local mock
  reply, preserving the typed draft and releasing its synthetic stream.
- The ARM64 ad-hoc package passed explicit Base installation, digest validation,
  real transcription, advanced native options, audio entitlement verification,
  and clean-HOME application readiness without global AgenC/Node dependencies.
  No hardware microphone or real chat-provider request was made.

The macOS release workflow now prepares the ARM64 and Intel engines on separate
native runners, transfers both verified artifacts, and verifies their contents
again before packaging. This workflow contract is tested locally; hosted signing,
notarization and other-architecture execution are not claimed by these checks.
