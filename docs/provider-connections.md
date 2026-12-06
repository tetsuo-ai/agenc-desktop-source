# Provider connection cards

## Connection choice

The GitHub provider connects to GitHub Copilot through Core. It does not use
GitHub Models, whose catalog and inference service retired on July 30, 2026.
Desktop no longer offers a refresh against that retired service or forwards
the Copilot token there. Account-specific Copilot model discovery needs a
matching Core discovery contract; until then, model IDs can be entered in the
picker. [GitHub's retirement notice](https://docs.github.com/en/github-models)
distinguishes the two services.

OpenAI and xAI cards separate **Account · OAuth** from **API key**. Selecting a
card edits the connection choice; **Use account / Use API key** explicitly
activates it. The current connection remains visible independently of the
draft. Adding a key or signing in is not an implicit method switch.

Desktop persists non-secret choices in `provider-auth.json` under its own
userData directory. Keys remain in encrypted OS storage; OAuth tokens remain
in Core's auth store. Selection does not log out or delete either credential.
The selected method is validated by Core and passed to newly created and
cold-resumed agents. Already-live agents retain their connection. Explicit
modes fail closed when credentials are missing; there is no automatic switch
to a different billing route.

Cards keep descriptions to one line. The API key row shows only its saved
state; the credential slot and storage detail remain in tooltips. Repeated
connection instructions are removed. Models shows the picker count only,
with model names, search and refresh in the existing picker popup.
The key prompt names the provider once, uses a generic masked input and one
focus border, and keeps its description on one line. It does not expose the
environment-variable slot in the visible description or placeholder.

Both Desktop and Core must include the authentication-selection contract.
Older Core builds display an update requirement rather than pretending that
an unsupported method was applied. Model discovery follows the effective
connection, not the mere existence of an OAuth token.

## Provider balance and local usage are different

The API section shows a manual balance/allowance refresh where supported.
Opening a card or replacing a credential does not request billing data.
Changing credentials invalidates an old result. Requests run only in main,
read one fixed encrypted credential slot, reject redirects, enforce a timeout
and body-size limit, and never return upstream error text or keys to renderer.

| Provider | API result shown | Official reference |
| --- | --- | --- |
| DeepSeek | Account funds, currency retained | [User balance](https://api-docs.deepseek.com/api/get-user-balance/) |
| Kimi global | Available account balance in USD | [Check balance](https://platform.kimi.ai/docs/api/balance) |
| OpenRouter | Remaining key allowance, **not** account credits | [Current API key](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) |
| Other configured APIs | Explicit unavailable state and fixed billing-console link when known | Per-provider references in `shared/providerBalance.ts` |

OpenRouter account credits require management credentials; an uncapped key is
not a zero balance. Account-only sign-ins, coding-plan quotas and cash credits
are not interchangeable. Venice remains console-only while using a shared
custom-endpoint credential, which must not be blindly sent to Venice.

Recorded local spend comes from the device's usage ledger, with missing costs
and attribution shown as partial. It includes recorded OAuth and API usage,
not an API-key-specific invoice, account balance, or complete cross-device
history. New explicitly known subtotals remain monotonic when later turns
have unknown costs. Unknown legacy data is not backfilled with guessed prices.

The optional monthly USD warning is stored per provider in Desktop settings.
It uses this device's local calendar month and recorded subtotal. It displays
an advisory in the card and never stops tasks or enforces a provider budget.

## Verification

Provider cards animate their measured content height over 300 ms on both
expansion and collapse. Async content and width changes resize smoothly,
and reversing direction continues from the current height. Closed content
is immediately inert and removed after collapse; focus returns to the card
header when needed. Reduced-motion preferences disable the transition.

Native provider-card tests exercise explicit activation, pending/error states,
missing credentials, correct model catalogs, retained credentials, keyboard
input, four themes and narrow layouts. Native spend-panel tests cover manual
refresh, currency, stale results, usage updates and warning persistence inputs.
The native motion test samples animation frames, async layout changes, rapid
reversal, collapsed keyboard exclusion and reduced-motion behavior without
repeating provider requests or modifying credentials.
Core and main-process tests verify authentication precedence, session env
routing, fixed balance hosts, IPC validation and isolated key lookup.

Build/test success is not installation. Do not close unrelated AgenC instances
or restart a daemon with active work as part of this UI change.

## Ollama Cloud

Ollama Cloud is a native Cloud provider (`ollama-cloud`), with the standard
Add key / Update key flow. `OLLAMA_API_KEY` uses the existing encrypted key
store and per-session credential forwarding. Local Ollama remains a separate
keyless provider; no local server or shared Custom endpoint is involved.

Main pins credentialed discovery to `https://ollama.com/v1/models`, rejects
redirects, limits the response body and reports failures without reflecting
server bodies or secrets. Successful listings are authoritative, including
an empty listing; refresh can add new IDs and remove retired ones. Core owns
the inference contract and model capability metadata. Regenerate the Desktop
snapshot with `node scripts/generate-ollama-cloud-models.mjs <core>/runtime`.

Verified on 2026-09-11: all 20 catalog IDs and native `/api/show` metadata;
Electron key storage, discovery, DeepSeek V4.1 Flash streaming and image input,
image tool-result relay followed by file creation, and GPT OSS 20B inference.
Direct short probes returned answers for 19 of 20 models. Nemotron 3 Ultra
timed out at Ollama in both tested modes; listing a model is not a latency or
account-quota guarantee. Usage and billing are linked to the Ollama account;
Desktop does not invent a balance for an undocumented balance API.

Reviewed model rows now come from Core's catalog using
`scripts/generate-reviewed-models.mjs <core-runtime-source> [--refresh-manifest] <provider...>`.
The manifest records exact reviewed IDs. Generation requires the pinned Core checkout. A pin change requires a full
regeneration; focused refreshes may preserve other rows only from the same pin. The checked-in
metadata carries exact known limits, separate default output reservations and
upper limits, supported efforts, and adapter-compatible vision flags. Bedrock's
current adapter remains text only. OpenRouter effort controls are generated only when the source Core wire
contract accepts them through its reasoning envelope.

This refresh adds Sonnet 5.5 and Haiku 4.5, all reviewed OpenRouter tool models,
current Groq models, active documented Bedrock Converse tool models, Copilot
GPT-6 Astra/Sol/Luna and Claude Opus 5.5, and native Qwen, Z.AI, Mistral, OpenAI, Gemini and NVIDIA rows. OpenAI platform
additions do not automatically gain ChatGPT subscription access. The shared Cerebras picker
omits Gemma 4 31B after its retirement from shared inference; explicit dedicated
IDs retain their metadata. Qwen Token Plan and Z.AI Coding Plan keep their
separate verified allowlists.

The 2026-11-20 refresh (Core `fix/w21-model-lists`) takes Core's lists checked
against the providers that day: OpenRouter's 326 current tool models (300 before;
the ids OpenRouter stopped listing leave the picker and Core refuses them with a
date), NVIDIA NIM's served tool models with contracts (Nemotron 3.5 Super VL, Core's
new NIM default, Kimi K3.1 Pro, Mistral Large 4, Step 5 Preview, Muse Glimmer,
Nemotron 3.5 Bolt), OpenAI o3 with its contract, and Ollama Cloud's current models
(Inkling 2 Small, Kimi K3.1 Pro, MiMo V2.6 Flash and Pro) with the six it retired
marked unavailable. The manifest refresh keeps only rows with tool use, as
generation requires.

The Qwen PAYG fallback now includes 66 reviewed international chat/tool IDs,
including explicitly documented Alibaba-hosted models. Beijing-only direct IDs
are excluded from the international picker. Z.AI includes 11 standard API rows;
rounded limits without an exact published value remain unknown. MiniMax includes
all eight documented PAYG models, exact output upper limits and M3's priority
tier. The plan-only M3.1 preview is excluded from the PAYG picker.
The 11 Mistral rows include the documented `mistral-large-latest`, `zai-glm-5-3`
and `zai-glm-5-2` routes even when an account's model listing omits them. Their
exact token limits remain unknown because the official cards use rounded values.
Mistral Medium remains the default.

The source and protocol pins include the companion Core catalog, wire and
budget fixes. Merge the Core model stack before this Desktop PR. Each later pin
update must regenerate all reviewed rows from that exact checkout and rerun the
protocol drift and picker tests.
