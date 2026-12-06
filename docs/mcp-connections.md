# MCP connections

Desktop now negotiates explicit, versioned MCP management capabilities with Core. A readable inventory or successful health check does not imply that authentication, edits, activation or logout are supported.

## Connection lifecycle

- Both custom and plugin-owned remote servers can offer Connect, Cancel and Disconnect. Editing an immutable plugin definition is not required to authenticate it.
- Authentication is an explicit browser action. Desktop accepts success only when Core confirms the exact server name and `authenticated: true` in a schema-version-1 response. Disconnect likewise requires an exact negative confirmation.
- Only one browser flow runs at a time. Cancellation terminates its CLI process; leaving or remounting the Plugins pane cancels the flow owned by that pane. App shutdown also cancels pending flows.
- Plugin operation IDs remain exact (`plugin:figma:figma`); the shorter display name is cosmetic. Plugin enable/disable uses Core's per-server configuration override, not a manifest edit.
- Unsupported Core actions are disabled. The UI offers Update Core instead of assuming OAuth support from inventory data.

## Configuration and credentials

The editor accepts only public OAuth metadata: client ID, scopes, metadata URL and callback port. No client secrets or tokens cross the configuration IPC boundary. Core owns OAuth credentials in native secure storage.

Omitting the whole `oauth` property preserves it, `null` clears it, and an explicit object replaces the public options. Switching to STDIO clears OAuth, including a new unsaved OAuth choice. Revision-checked patches preserve redacted environment values; a `configured: false` tombstone removes the value.

Core's companion implementation provides HTTPS discovery and token exchange, a loopback callback, state and PKCE checks, bounded authentication, refresh ownership checks and logout invalidation. These source changes must ship together with Desktop before native OAuth becomes available to users. Provider admission and actual account consent remain separate requirements.

## Verification

Run the desktop build and focused suites:

```sh
npm run typecheck
npm run build
npx vitest run tests/mcp-connection-contract.test.ts tests/mcp-cli-cancellation.test.ts tests/mcp-connection-behavior.test.ts tests/mcp-editor-behavior.test.ts tests/plugin-operation-contract.test.ts tests/plugin-installation-actions-behavior.test.ts
```

The Electron fixture uses an isolated profile, blocked network requests and mock IPC. It covers connect/cancel/disconnect, failed confirmation, pane remount, plugin activation, old-Core gating, HTTP-to-STDIO switching, and light/dark/glass layouts at 360 and 900 pixels. It does not connect an account.

An optional cross-repository test executes the actual Core MCP CLI source through Desktop's bridge and inventory adapter:

```sh
AGENC_CORE_SOURCE=/absolute/path/to/agenc-core npx vitest run tests/mcp-core-roundtrip.test.ts
```

This test bypasses product bootstrap and migrations, uses a fresh temporary home and plugin root, and covers real configuration writes, redaction, conflict detection, activation and secret deletion. Its fixture commands are never started; it configures no OAuth account and does not read native credentials. The Core checkout must have its development dependencies installed. Without an explicit checkout, this test is skipped.

## Release status

Local verification on 2026-09-06: Desktop typecheck and production build passed; the twelve focused test files passed 137 tests, and the explicitly enabled actual Core CLI roundtrip passed separately. The independent review also checked authentication ownership, header isolation, cancellation and credential removal. These are scoped checks, not the entire product test suite.

The nine integration packages and Developer Essentials live in the separate AgenC plugins repository as unsigned candidates. They are not in the production marketplace. The candidate validation, provider prerequisites, license provenance and publisher-signature checks are documented there in `docs/developer-integrations.md`.

Local source tests and a successful build are not evidence of deployment, provider admission, account connectivity or signed-package installation. No live app profile or production catalog was changed during these isolated tests.
