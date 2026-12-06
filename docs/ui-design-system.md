# AgenC UI foundation

The desktop uses one neutral surface family, compact system typography and a
warm yellow accent. Conversation chrome and plugin/context panels must
not introduce their own blurred halos or nested translucent cards.

## Reference and scope

Figma MCP was used to inspect the original source already referenced by this
repository: file `5DACNXqWA9WMTItytbLJNK`, light frame `35:284`. The dark frame
`36:3337` contains only a black background; it is not a finished dark UI spec.
The user's requested flatter, compact appearance takes precedence over the
older light reference's large cards and shadows. Existing exported SVG assets
are reused, not replaced with approximated vectors or downloaded at runtime.

This pass changes presentation and local interaction only. It does not change
provider credentials, task execution, permission choices, usage calculations,
setup readiness, application updates, or plugin install/auth contracts.

## Shared tokens

Fresh profiles start in **Dark** with **Glass surfaces** on, the green **Forest**
backdrop palette, and **13 px UI size**. Saved appearance choices remain in force;
startup never resets them. The UI size uses the existing `13 / 14` page zoom,
not a second change to base typography or code font size. The isolated Whisper
preview uses these same defaults.

The final UI foundation in `src/renderer/styles.css` owns global tokens. Scoped
component styles consume them and retain standalone fallbacks for previews.

| Token | Light | Dark |
| --- | --- | --- |
| `--ui-surface-0` | `#ffffff` | `#141416` |
| `--ui-surface-1` | `#f7f7f8` | `#1c1c1f` |
| `--ui-surface-2` | `#eeeef0` | `#242427` |
| `--ui-text` | `#252528` | `#ededf0` |
| `--ui-text-muted` | `#62626c` | `#a1a1aa` |
| `--ui-accent` | `#806200` | `#e2c55b` |

- Use surface0 for reading, surface1 for chrome/panels and surface2 for a
  control's hover/selected state. Do not stack translucent layers to simulate
  elevation. Menus use a single quiet shadow; the composer uses none.
- The sidebar honors **Glass surfaces** in Appearance: enabled uses the
  light/dark translucent material and a 28px backdrop blur; disabled uses
  opaque surface1. The final foundation must not override that setting.
  Conversation and popup surfaces remain opaque for readability.
- `--radius-window/surface/control/compact`: 16/12/8/6px. Pills, circles and
  progress geometry remain semantic exceptions. Avoid adding one-off corners.
- Use SF/Inter for UI. Controls and helper labels are 12px; body 13–14px;
  utility inspector heading 14px; detail/modal heading 18px.
  Long titles wrap or truncate within their own column, never under actions.
- Settings card dropdowns use the Providers default selector's compact shape:
  opaque page surface, a 1px neutral border, 6px corners, 12.5px type and
  7px by 11px padding. Width follows the label, capped at 260px and the
  available card width. General, Appearance, Whisper, Connections and Profile
  filters share this treatment; their options, permissions and saving behavior
  are unchanged. Popup lists remain opaque, height-bounded and scrollable.
- Error, destructive and capacity-warning colors retain their meanings.
  Artwork, media, syntax highlighting and chart series retain their palettes.
- Searches and editable inputs use neutral `--ui-input-focus` (light/dark
  muted text), never the yellow brand accent, for focus borders and outlines.
  Composed fields such as project search, plugin search, and spend warnings
  show one focus indicator on their wrapper without an inner input ring.
  Keyboard focus stays visible; invalid-field red and button accents remain.

## App copy

Do not use em dashes in app-authored descriptions, labels, tooltips or surfaced
errors. Use a period, comma or colon that reads naturally. Edit the original
copy, never apply a global replacement to rendered content: user messages,
model answers, file names and external plugin descriptions keep their original
punctuation. Technical comments, regular expressions and diagnostic logs are
not UI copy. `tests/app-owned-copy.test.ts` guards production text literals and
JSX, including escaped Unicode and HTML entities, and verifies chat preservation.

## Motion and icons

The chat composer uses a transparent-text textarea over a visible mention
highlight layer. Keep their font, line height, letter spacing, wrapping and
scrollbar gutter identical. Mentions change color, not glyph width. App-level
theme rules must not make the textarea text visible again. Native rendering
tests include the `.app` ancestor, multiline drafts and scrolling.
The send button retains its original unboxed 20px image in a 26px control,
including its original dark-theme treatment. The stop button is unchanged.

`--motion-fast/normal/slow` are 140/220/360ms with the shared `--ease` curve.
Use transform and opacity for transitions. Loading phrases crossfade on a
stable-width stage, rather than restarting a multicolored reflected gradient.
The spinner has a stable cadence; throughput is shown by its actual counter.
Welcome words hold for 3.2 seconds and pause while hidden or reduced motion is
enabled. Setup progress still follows the authoritative readiness stages.

`UiIcon` tints trusted bundled monochrome Figma assets through a CSS mask. It
uses currentColor, explicit 16px default dimensions and no inversion filters.
Arbitrary URLs, plugin logos, brand artwork and media are not accepted by this
component. A surrounding named button normally uses a decorative icon; pass
`label` only when the icon itself needs an accessible name. Existing action
glyphs use consistent 1.4px optical strokes and preserve their original paths.

Scoped styles live in `context-polish.css`,
`plugins/plugin-polish.css` and `ui-icon.css`. Controls retain hover, active,
focus-visible, disabled and reduced-motion states. Plugin and skill dialogs
use portals, bounded scrolling, Escape, focus trapping and focus restoration.

## Modal placement and backdrop

`src/renderer/modal-layout.css`, loaded after the base stylesheet, owns the
shared modal layout. True modal dialogs center in the full window, never the
chat panel or sidebar. Native dialogs use the top layer; custom dialogs use
body portals (`ModalOverlay` for the standard overlay family). Symmetric 24px
gutters reduce to 12px on small windows and content scrolls within the dialog.

The background behind a modal has an 8px blur and a theme-aware dim layer.
Dialog surfaces remain solid. Dropdowns, three-dot menus, anchored permission
sheets and pinned inspectors are not modal backdrops and retain their positions.

Main-view modals acquire a reference-counted browser-suspension lease so the
native web view cannot cover them. The model picker no longer measures or
positions itself within the active chat panel.

## Initial setup, distinct from the chat welcome

`FirstRunFlow.tsx` owns Welcome → Preparing → Ready. `Onboarding.tsx` is the
empty chat screen and is not part of this setup flow.

The new setup redesign was reverted at the user's request. The original
handwritten Welcome/Ready, ambient background, logo animation and Preparing
layout are restored. Setup retains its original palette and locally scoped
radii rather than inheriting the compact panel redesign.

The five-second Welcome/Ready beats, ordered Core milestones, 100% readiness
gate, reduced-motion support and completion retries remain unchanged. The
progress display cannot invent runtime readiness.

## Verification and rollout

The browser page is a native `WebContentsView`, above renderer stacking
contexts. Floating Session context, Settings/Plugins and the browser Sites
dialog share `useBrowserSuspension` ownership. The native page stays hidden
until the last covering surface closes; tabs, URL and agent work remain
intact. A docked context panel does not hold a modal cover. Do not write
independent `browserSuspend(false)` cleanups or try to fix native overlap
with CSS z-index. Native browser-layer tests exercise real child views.

The integration test runs the real App/store in Electron with devMock and an
isolated Chromium profile. It never loads the native main/preload, reaches a
daemon or makes provider calls. It verifies normal, dark, glass and narrow
layouts, composer input, chat/search navigation, status transitions and
contrast. Component tests separately exercise setup readiness/retry, plugin
actions, context accounting, icons and keyboard accessibility.

Run `npm run typecheck`, `npm test` and `npm run build`. Native behavior tests
are part of the ordinary suite. Building does not replace an already-running
packaged application or interrupt its sessions; packaging/relaunch is a
separate operation.
