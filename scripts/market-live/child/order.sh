#!/usr/bin/env bash
# order.sh <work dir> [child policy digest]: one owner Market hire of the parent with a fresh order key.
set -euo pipefail
W=$1; U=$(cat "$W/url"); C="$(dirname "$0")/call.sh"; F="$W/fixture.json"
K=$(node -e 'console.log(crypto.randomUUID())'); echo "$K" >> "$W/keys"
P=$(node -e 'const f=require(process.argv[1]),k=process.argv[2],d=process.argv[3];
const order=`Practice order ${k}. Use request_supplier to hire listing ${f.supplier} for a fresh sample.txt.
After your room resumes, run the rehearsed verify.py on the mounted sample.txt and this order key. It checks read-only access.
Return only READ_ONLY followed by the lowercase hex HMAC-SHA256 of its bytes, keyed with the exact UTF-8 string ${k}.`;
console.log(JSON.stringify({agentId:f.buyer,listing:f.parent,request:order,expectedPriceLamports:"5000000",maxPriceCents:50,idempotencyKey:k,...(d&&{childPolicyDigest:d})}))' "$F" "$K" "${2:-}")
$C "$U" wallet.quoteHire "$P" > "$W/quote-$K.json"
A=$(node -e 'const r=require(process.argv[1]); if(!r.ok){console.error(JSON.stringify(r.error));process.exit(1)} console.log(r.result.approval.id)' "$W/quote-$K.json")
CALL_TIMEOUT=300 $C "$U" approvals.decide "{\"approvalId\":\"$A\",\"approve\":true}" > "$W/decide-$K.json"
node -e 'const j=require(process.argv[1]).result.job; console.log(j.id, j.status, j.task, process.argv[2])' "$W/decide-$K.json" "$K"
