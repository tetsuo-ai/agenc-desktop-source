#!/usr/bin/env bash
# run.sh <work dir> [debug port]: the whole practice run of production.mjs on the ordinary build.
# Env as fixture.sh. Leaves Desktop running; stop.sh <work dir> ends it.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=${1:?work dir}; port=${2:-9391}
"$here/fixture.sh" "$W" "$port" > "$W.url"
mkdir -p "$W"; mv "$W.url" "$W/url"; U=$(cat "$W/url")
node "$here/setup.mjs" "$U" "$W/fixture.json" | tee "$W/setup.log"
node "$here/pair.mjs" "$U" "$W/pair.json"
F="$W/fixture.json"
j() { node -e 'console.log(require(process.argv[1])[process.argv[2]])' "$1" "$2"; }
AGENC_MARKET_PAIR_CODE=$(j "$W/pair.json" code) node "$here/production.mjs" "$U" "$U" "$U" "$(j "$W/pair.json" profile)" \
  "$(j "$F" parent)" "$(j "$F" parentName)" "$(j "$F" supplier)" "$(j "$F" label)" "$(j "$F" cap)" 2>&1 | tee "$W/production.log"
