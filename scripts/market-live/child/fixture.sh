#!/usr/bin/env bash
# Practice fixture for production.mjs: the built Desktop (out/main) on its own
# profile, the practice (sandbox) LiteSVM wallet, the real job room and a
# renderer debugging port. One Desktop process holds the one practice chain, so
# the buyer Market, the chat and the parent seller are the same renderer.
#   fixture.sh <work dir> [debug port]     (prints the renderer ws URL)
# Build first with the ordinary `npm run build:job-room && npx electron-vite build`.
# Env: AGENC_PROTOCOL_DIR (built protocol), AGENC_JOB_ROOM_ASSETS (room files),
#      AGENC_JOB_ROOM_PROGRAM (built job room), AGENC_FIXTURE_DISPLAY (Xvfb display),
#      AGENC_FIXTURE_CORE (folder holding the real `agenc` command, default ~/.local/bin).
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
work=${1:?work dir}
port=${2:-9398}
mkdir -p "$work/user-data/wallet" "$work/agenc-home"
chmod 700 "$work" "$work/user-data" "$work/agenc-home"
# Practice money from the first start.
printf '{"network":"sandbox"}\n' > "$work/user-data/wallet/desktop.json"
export AGENC_WALLET_SERVICE="${AGENC_PROTOCOL_DIR:?}/packages/agenc-wallet/dist/cli.js"
export AGENC_HOME="$work/agenc-home"
# The deterministic model (model.mjs) for chats and job rooms alike.
model_port=${AGENC_FIXTURE_MODEL_PORT:-9498}
node "$(dirname "$0")/model.mjs" "$model_port" "$work/model.log" >"$work/model.out" 2>&1 &
echo $! > "$work/model.pid"
printf '%s\n' 'config_version = 2' 'model_provider = "openai-compatible"' 'model = "local-model"' '' \
  '[providers.openai-compatible]' "base_url = \"http://127.0.0.1:$model_port/v1\"" > "$AGENC_HOME/config.toml"
chmod 600 "$AGENC_HOME/config.toml"
export OPENAI_COMPATIBLE_API_KEY=stand-in-key
export AGENC_MARKET_BACKGROUND=off
# The real Core the chat and the job rooms run.
export PATH="${AGENC_FIXTURE_CORE:-$HOME/.local/bin}:$PATH"
export DISPLAY=${AGENC_FIXTURE_DISPLAY:-:98}
"$repo/node_modules/electron/dist/electron" "$repo" --user-data-dir="$work/user-data" \
  --remote-debugging-port="$port" --no-sandbox >"$work/desktop.log" 2>&1 &
echo $! > "$work/desktop.pid"
for _ in $(seq 1 120); do
  url=$(curl -s "http://127.0.0.1:$port/json/list" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const p=JSON.parse(s).find(t=>t.type==="page"&&!t.url.startsWith("devtools"));if(p)console.log(p.webSocketDebuggerUrl)}catch{}})' || true)
  if [ -n "$url" ]; then echo "$url"; exit 0; fi
  sleep 0.5
done
echo "Desktop did not open a renderer; see $work/desktop.log" >&2
exit 1
