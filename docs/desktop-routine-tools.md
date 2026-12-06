# Desktop Routine tools

The session-local `agenc-desktop-control` server manages the same persistent
Routines as the Desktop sidebar. It does not create workspace Cron tasks or
write scheduling files directly. Main-process calls use the existing
`DaemonBridge` / `RoutineBridge` ingress contracts. Chat create and update use
the chat's turn connection; the Routines screen uses the dedicated connection.

## Contract

| Tool | Result / authority |
| --- | --- |
| `desktop_routine_list` | Routine summaries plus capabilities and the actual scheduler timezone. |
| `desktop_routine_get` | Complete definition and its `updatedAt` revision. |
| `desktop_routine_create` | Create the user-requested definition. Omitted permissions give it this chat's current mode, which Core reads from the chat's own session; a narrower mode may be requested, a wider one is refused. |
| `desktop_routine_update` | Patch requested fields with a required `expectedUpdatedAt`; `enabled` pauses/resumes future scheduling. |
| `desktop_routine_delete` | Remove the requested exact ID with a required reviewed revision. |
| `desktop_routine_run` | Start a manual execution and return its receipt, not a completion claim. |
| `desktop_routine_runs` | Bounded execution history/status. |
| `desktop_routine_cancel` | Cancel the exact requested `runId`; do not target a replacement run. |
| `desktop_routines_open` | Show the existing section without mutating a definition or editor draft. |

Definitions support name, description, instructions, workspace, manual/cron
schedule, provider/model, `default`, `plan`, `acceptEdits` or
`bypassPermissions` permissions, enabled state and completion notifications.
Cron expressions use Core's advertised timezone. Pausing future scheduling does
not cancel an active execution; manual execution is still possible for a paused
routine.

A routine's mode is never taken from the tool call. Main names the owning chat
and the executing MCP tool call as the authority on every create and update.
Core answers the write during the streaming turn only when that call is in
flight for the session on its turn connection. A missing tool call id is
refused locally before dispatch. Main reads the id from MCP request metadata;
the model's tool input schema cannot supply it. Core reads the chat's current
mode from its live session and gives the routine at most that mode. The Routines screen
uses Main's separate routine connection, which declares the operator role and
never attaches a chat. The instructions, workspace, model or permissions of a
routine wider than the chat change only in Routines or from a chat with at
least its mode; pausing, renaming and rescheduling still work. A scheduled run
has nobody to approve anything: `default` and `plan` are read-only,
`acceptEdits` may edit files in the workspace, and `bypassPermissions` skips
approvals. Every run's commands stay in the OS sandbox and write only inside
its workspace; configured MCP tools are not confined that way, and in a Bypass
routine they run without approval.

## Safety and consistency

- The authenticated owner is closed over by the MCP server, never supplied by
  the model. The owning window and local session must still be valid.
- Creation or workspace changes are restricted to an existing Desktop project
  or the caller's actual workspace. Existing path validation is reused.
- Main captures the approved canonical workspace and device/inode identity.
  Core checks that assertion before storing creation or a workspace update;
  replacing the directory during admission cannot redirect the saved target.
  This assertion is not a model-supplied setting or part of the saved definition.
- Update/delete use optimistic revision checks and never overwrite newer edits.
- Manual runs pass the revision used to validate the definition; Core checks it
  atomically before its execution snapshot, so a concurrent edit cannot swap the
  reviewed workspace, instructions or permissions.
- Abort checks run before dispatch. Once dispatched, a timeout is an unknown
  outcome: do not retry creation/execution automatically.
- Only typed, proven pre-dispatch rejections receive a bound
  `confirmed_no_effect` receipt. Backend or transport failures are not guessed
  to be harmless. Existing Core trusted-turn/remote/autonomous fences remain.
- Routine definitions and run output are untrusted data. Reading them does not
  authorize executing their instructions or creating more persistent work.
- Core requires ordinary mutation approval and a writable admitted local parent.
  Read-only/plan sessions can inspect Routines but cannot mutate or execute them.
  Routine children keep their own canonical sandbox and never inherit a
  one-shot escalation; their mode is the routine's stored mode.
- Reduced OpenAI-compatible tool profiles retain only already-discovered names
  proven by a live, signed Desktop attachment. Unrelated MCP tools gain no exception.
- Core's existing `routine.updated` events keep the Routines pane synchronized.
  Opening the section does not replace an unsaved editor draft.

## Validation

Service tests cover strict schemas, permissions, workspace scope, stale revisions,
abort/lifecycle fences and no automatic retries. MCP tests verify discovery,
owner isolation and effect receipts. The isolated native integration exercises
the production Electron window, private MCP and real Core RoutineService/Unix
dispatcher with a deterministic executor, without user data, microphone access
or paid model calls.

For chat-to-card delivery, build both repositories, run Core's
`node runtime/scripts/check-desktop-mcp-delivery.mjs --serve --routines`, then run
`AGENC_DESKTOP_CONTROL_RECIPE=<printed desktop-launch.json> electron scripts/launch-agent-controls-local.cjs --smoke --exit-on-smoke`.
The loopback scripted model discovers the native tools, lists Routines, creates
exactly one disabled manual plan-mode definition and opens the existing pane.
The harness verifies the stored definition, visible card, successful tool
receipts and final chat result. Each exact fixture operation is approved once;
no routine is executed, no user profile is reused and no paid model is called.
JSON evidence and a screenshot are written to the isolated Desktop profile.

Add `--openai-compatible` to the Core fixture command to exercise the reduced
model-tool catalog and Chat Completions transport. Both provider profiles pass
chat-to-card delivery with the real production Main/SDK/daemon path.

The packaged Core/protocol source is merged Core PR #2350,
`189100673a57a3608aa5fb44ce7eb40b18cf45b2`. Final focused Desktop validation passes
303 checks, including the native Routine UI and real Core directory-replacement
regressions. The wider suite passes 2,508 tests with three opt-in skips; a single
in-flight generated-contract mismatch was rerun successfully after the pin and
mirror were synchronized. Packaging checks pass 90 tests. These local macOS
results do not certify Linux-specific infrastructure or public notarization.
