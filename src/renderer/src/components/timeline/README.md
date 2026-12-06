# Standalone timeline parts

These components follow timeline1/DESIGN.md section 3.1. They do not fetch data,
subscribe to events, or change the transcript. Import each component directly.
The existing renderer stylesheet contains their `tl-` rules.

| Component | Props | Behavior |
|---|---|---|
| `ChangesCard` | `{ part: ChangesPart }` | File operation and line counts. Labels tool calls or a workspace snapshot. A file button opens its stacked diff using the existing `DiffView`. Missing file content says it is unavailable. |
| `PictureStrip` | `{ part: MediaPart, resolveSrc?: (path: string) => string }` | Labels made, opened and attached pictures. Hides broken tiles. Opens a modal viewer with fit, zoom, scrolling, Escape and focus return. |
| `PlanCard` | `{ part: PlanPart, defaultOpen?: boolean, onCopy?: (text: string) => void \| Promise<void> }` | Starts open unless requested otherwise. Pending, running and done steps. Copies a checklist with state preserved. Reports copy success or failure. |
| `ReasoningPreview` | `{ part: ReasoningPart, defaultOpen?: boolean }` | Starts collapsed. One-line preview. Expands plain text, or says that the full text was not reported. |
| `CommandOutput` | `{ part: StepPart & { exitCode?: number } }` | Safe ANSI spans, a 260px scrolling box, a 65,536-character tail cap, dropped-output notice, and an explicit exit code or missing-code label. |
| `TurnUsageRow` | `{ usage: TurnUsage }` | Individual token counts and cost. Labels reported, estimated or not reported. A plan call says “Plan sign-in” without dollars. |
| `TurnEndNotice` | `{ end: TurnEnd }` | Stopped, all interruption causes and resume states, and all retry/chat-usability combinations. A done turn renders nothing. |

The types live in `types.ts`. They are structural contracts, not another store.
Phase 2 can replace these imports with canonical turn-model types when those
exist. Key mounted components by `part.id` so local disclosure state belongs to
the right part. Pass whole, current snapshots. Do not mount a second copy of the
same turn's media or usage beside these components.

The only design addition is optional `exitCode` on the command component's part.
The requested exit-code display cannot be derived from `state`. Do not invent
zero for a completed step. The adapter must supply a code only when the source
reported one. Other section 3.1 shapes are unchanged.

`ChangesPart.diff` accepts standard unified text. `changesDiff.ts` extracts the
selected file and adapts it to the existing apply-patch renderer. It also accepts
apply-patch text. The existing `DiffView` supports stacked layout only. Binary
changes, rename-only changes without hunks, and unsupported quoted paths may have
no available diff. Paths with Git octal quoting are deliberately left unmatched;
the adapter should supply decoded paths in unified headers if it needs them.
File counts and provenance belong to the adapter. This component never scans the
workspace or claims that tool calls found every change.

The existing media gallery and lightbox are private functions in `Transcript.tsx`.
That file is owned by phase 2, and its lightbox has no zoom. This folder therefore
uses a separate viewer and reuses `useBrowserSuspension` and the same local-media
URL format. The default resolver encodes local paths as `agenc-media://` URLs and
passes existing blob URLs through. It never treats a supplied path as a remote
URL. Only trusted host code should override `resolveSrc`. The host must validate
media access and supply image paths, not arbitrary remote URLs. In phase 2, this
viewer can become the shared viewer when editing Transcript is in scope.

The existing terminal is a live xterm PTY, not a reusable static ANSI component.
`ansi.ts` renders SGR colours, weight, italics and underlines as React nodes. It
strips terminal commands and OSC links. It is not a cursor-motion emulator.
The source must still cap retained output at 64k and set `outputDropped`; the
component's own cap only protects rendering. Mount live output only inside an
opened step. ANSI colour state before a dropped prefix is not recoverable.

Usage has one mark for the whole object, as specified by the design. The adapter
must not mark estimated cost as reported. Omit absent fields and use `missing`
when nothing is known. Zero is shown only when explicitly supplied with a known
mark. Cached and reasoning counts are labelled separately, never added again to
input and output totals. Any `planCall: true` suppresses dollars, per the contract.
Retry and resume notices give advice only. The host owns any retry/resume action.

## Checks and captures

Run from the clone after `source ~/.nvm/nvm.sh` and `nvm use 26` on this PC:

```sh
nice -n 19 npm run typecheck
nice -n 19 npx vitest run tests/timeline-parts.test.ts --maxWorkers=1
nice -n 19 npx vite --config vite.timeline-parts.config.ts
```

With that preview running, in a second shell:

```sh
ELECTRON_DISABLE_SANDBOX=1 ELECTRON_OZONE_PLATFORM_HINT=headless \
  nice -n 19 npx electron --no-sandbox scripts/check-timeline-parts.cjs
```

The preview is `/timeline-parts.html` on port 5199. It does not start Desktop's
main process, a daemon or Market. The script uses one isolated offscreen Electron
window. It checks interaction, caps, focus return, overflow and text contrast.
It captures light, dark, dark glass and light glass. The default output is
`../captures`; override it with `AGENC_TIMELINE_PART_CAPTURES`.
`results.json` lists all captures. The script leaves isolated Chromium profiles
there too. Follow the job's HEAVY slot and memory rules before running it.
