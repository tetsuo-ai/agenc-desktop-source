#!/usr/bin/env python3
# Builds src/main/outsideAgents/agentEnvironmentNames.ts from inventory.json: each agent CLI's own variables (names only,
# with the source of each), checked against its docs, --help, official source and binary. Usage, from the repository:
#   python3 scripts/outside-agent-env/generate.py "$(npx vite-node scripts/outside-agent-env/core-names.ts | tail -1)" \
#     src/main/outsideAgents/agentEnvironmentNames.ts
import json, os, re, sys
inv = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "inventory.json")))["clis"]
NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")

def names(value):
    out = []
    if isinstance(value, dict):
        for k, v in value.items():
            if isinstance(v, list): out += names(v)
            else: out += names([k])
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, (list, dict)): out += names(item); continue
            for part in str(item).split(","):
                part = part.strip()
                if part.endswith("*") and NAME.match(part[:-1]): out.append(part)  # a prefix
                elif NAME.match(part): out.append(part)
    return out

def section(cli, *keys):
    out = []
    for k in keys:
        if k in inv[cli]: out += names(inv[cli][k])
    return out

documented = {
    "claude-code": section("claude", "A_credentials", "B_config"),
    "codex": section("codex", "A_credentials", "B_config", "B_source_only")
        + ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"],  # "the AWS SDK credential chain" (CX-bedrock)
    "grok": section("grok", "A_credentials", "B_config"),
    "opencode": section("opencode", "A_credentials_docs_named", "A_credentials_catalog_models_dev", "B_config_docs", "B_binary_only"),
    "hermes": section("hermes", "A_credentials_llm", "A_aliases_in_descriptions", "B_config_llm", "B_config_agent", "B_terminal", "other_documented_sections"),
    "pi": section("pi", "A_credentials", "B_config"),
    "antigravity": section("agy", "A_credentials", "B_config", "B_binary_only"),
    # Gemini CLI is retired; its authentication docs name these (google-gemini/gemini-cli docs/get-started/authentication.md).
    "gemini": ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_GENAI_USE_VERTEXAI",
               "GOOGLE_APPLICATION_CREDENTIALS", "GEMINI_MODEL"],
}
credentials = (section("claude", "A_credentials") + section("codex", "A_credentials") + section("grok", "A_credentials")
    + section("opencode", "A_credentials_docs_named", "A_credentials_catalog_models_dev") + section("hermes", "A_credentials_llm", "A_aliases_in_descriptions")
    + section("pi", "A_credentials") + section("agy", "A_credentials"))
all_prefixes = []
session = (section("claude", "C_sets_documented", "C_sets_binary_only") + section("codex", "C_sets", "C_never_inherited")
    + section("grok", "C_sets_documented", "C_binary_only") + section("opencode", "C_sets") + section("hermes", "C_sets")
    + section("pi", "C_sets") + section("agy", "C_sets_documented", "C_binary_only"))
# Set by the app that hosts a Claude Code session (seen in such a session's environment, 2026-11-19), and trace context.
# Gemini CLI marks its shell commands with GEMINI_CLI=1 (google-gemini/gemini-cli docs/tools/shell.md).
session += ["GEMINI_CLI"]
# Seen only in a Claude Code session's environment, set by the app hosting it (names read 2026-11-19), and trace context.
session += ["USE_LOCAL_OAUTH", "USE_STAGING_OAUTH", "DISABLE_MICROCOMPACT"]
session += ["CLAUDE_CODE_HOST_SESSION_ID", "CLAUDE_CODE_DESKTOP_APP_VERSION", "CLAUDE_CODE_USER_EMAIL", "CLAUDE_CODE_ACCOUNT_UUID",
            "CLAUDE_CODE_ORGANIZATION_UUID", "CLAUDE_CODE_SDK_HAS_HOST_AUTH_REFRESH", "CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST",
            "TRACEPARENT", "TRACESTATE", "BAGGAGE"]

# Never dropped: the variables every program needs, even where an agent also sets them for what it starts.
ordinary = set("""PATH HOME USER LOGNAME SHELL TERM TERM_PROGRAM COLORTERM LANG LC_ALL LC_CTYPE TZ TMPDIR TMP TEMP TMPPREFIX PWD
EDITOR VISUAL PAGER GIT_PAGER GH_PAGER GIT_EDITOR NO_COLOR FORCE_COLOR COLUMNS LINES HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
http_proxy https_proxy all_proxy no_proxy FTP_PROXY ftp_proxy WS_PROXY WSS_PROXY SSL_CERT_FILE SSL_CERT_DIR NODE_EXTRA_CA_CERTS
REQUESTS_CA_BUNDLE CURL_CA_BUNDLE NODE_OPTIONS XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME XDG_RUNTIME_DIR
GIT_OPTIONAL_LOCKS NoDefaultCurrentDirectoryInExePath COREPACK_ENABLE_AUTO_PIN""".split())

core = sys.argv[1].split(",")  # Core's provider variables, from providerEnvOverrides.ts
providers = sorted(set(credentials + core) - ordinary)
MARKERS = {"CLAUDECODE", "AI_AGENT", "AGENT", "OPENCODE", "TRACEPARENT", "TRACESTATE", "BAGGAGE", "GEMINI_CLI",
           "USE_LOCAL_OAUTH", "USE_STAGING_OAUTH", "DISABLE_MICROCOMPACT"}
def agent_named(name):
    return name in MARKERS or any(name.startswith(p) for p in all_prefixes_early)
all_prefixes_early = ["CLAUDE_", "CODEX_", "GROK_", "GROVE_", "OPENCODE_", "HERMES_", "PI_", "AGY_", "ANTIGRAVITY_", "GEMINI_CLI_", "CURSOR_", "VSCODE_"]
# Only an agent's own markers, ids, sockets and tokens: the generic proxy and CA variables Codex also sets stay ordinary,
# and so does Codex's own documented CA setting.
session = sorted(set(n for n in session if not n.endswith("*") and agent_named(n)) - ordinary - {"CODEX_CA_CERTIFICATE"})
session_prefixes = sorted(set(n[:-1] for n in names(sum([inv[c].get(k, []) if isinstance(inv[c].get(k), list) else list((inv[c].get(k) or {}).keys())
    for c, k in [("grok", "C_binary_only"), ("claude", "C_sets_documented"), ("hermes", "C_sets")]], [])) if n.endswith("*")))
session_prefixes = sorted(set(session_prefixes) | {"CLAUDE_PLUGIN_OPTION_", "HERMES_PROXY_TOKEN_"})

AGENT_PREFIXES = {"claude-code": ["CLAUDE_"], "codex": ["CODEX_"], "grok": ["GROK_", "GROVE_"], "opencode": ["OPENCODE_"], "hermes": ["HERMES_"],
                  "pi": ["PI_"], "antigravity": ["AGY_", "ANTIGRAVITY_"], "gemini": ["GEMINI_CLI_"],
                  # Agents and editors Desktop does not run: their session variables are never an outside agent's own.
                  "cursor": ["CURSOR_"], "vscode": ["VSCODE_"]}
all_prefixes = [p for ps in AGENT_PREFIXES.values() for p in ps]
def matters(name):
    # Only names a rule would otherwise drop need listing: agent-prefixed, provider variables, session names.
    return name in providers or name in session or any(name.startswith(p) for p in all_prefixes) or name in ("CLAUDECODE",)
own = {h: sorted(set(n for n in v if not n.endswith("*") and matters(n)) - set(session)) for h, v in documented.items()}

def words(items, indent="  "):
    lines, line = [], ""
    for item in items:
        if len(line) + len(item) + 1 > 110: lines.append(line); line = ""
        line = f"{line} {item}" if line else item
    if line: lines.append(line)
    return "\n".join(f"{indent}{l}" for l in lines)

out = []
out.append('''/**
 * Generated from the w20 inventory of each agent CLI's own variables (names only, never values), checked 2026-11-19:
 * Claude Code 2.1.327 (code.claude.com/docs/en/env-vars and the pages it links), codex-cli 0.167.1 (its docs and
 * github.com/openai/codex at rust-v0.167.1), Grok Build 1.0.89 (docs.x.ai/build/settings/reference and the guide it
 * installs in ~/.grok), OpenCode 2.3.2 (opencode.ai/docs, and models.dev's provider list, which it reads keys from),
 * Hermes Agent 0.23.2 (its environment-variables reference), Pi 1.5.2 (its environment-variables and providers docs),
 * Antigravity CLI 1.4.12 (antigravity.google/docs and its binary), and Core's own provider variables. Regenerate it
 * from those sources when a CLI changes (scripts/outside-agent-env); never add a guessed name by hand.
 */
''')
out.append("const list = (text: string): readonly string[] => Object.freeze(text.split(/\\s+/).filter(Boolean));\n")
out.append("/** Variables an agent CLI sets in the processes it starts: another session's markers, ids, sockets and tokens. */")
out.append("export const AGENT_SESSION_VARIABLES = list(`\n" + words(session) + "\n`);\n")
out.append("/** Prefixes of such variables (one per key, such as a plugin's options). */")
out.append("export const AGENT_SESSION_PREFIXES = list(`" + " ".join(session_prefixes) + "`);\n")
out.append("/** Model provider credentials and endpoints: Core's, and those any agent CLI documents for its own sign-in. */")
out.append("export const PROVIDER_VARIABLES = list(`\n" + words(providers) + "\n`);\n")
out.append("/** Each agent's own prefixes: a variable with another agent's prefix is that agent's. */")
out.append("export const AGENT_PREFIXES: Readonly<Record<string, readonly string[]>> = Object.freeze({\n" +
           "\n".join(f'  "{h}": list("{" ".join(p)}"),' for h, p in AGENT_PREFIXES.items()) + "\n});\n")
out.append("/** What each agent's own docs say it reads for its sign-in and configuration, among the names the rules above would drop. */")
out.append("export const AGENT_OWN_VARIABLES: Readonly<Record<string, readonly string[]>> = Object.freeze({")
for h, v in own.items():
    out.append(f'  "{h}": list(`\n' + words(v, "    ") + "\n  `),")
out.append("});\n")
open(sys.argv[2], "w").write("\n".join(out))
print("session", len(session), "prefixes", session_prefixes, "providers", len(providers), {h: len(v) for h, v in own.items()})
