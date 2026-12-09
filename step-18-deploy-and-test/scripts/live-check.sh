#!/usr/bin/env bash
# Step 18: checks that a deployed Worker answers like a protected MCP server.
# CI runs it after each staging and production deploy; run it by hand too:
#
#   bash scripts/live-check.sh https://learn-mcp-step-18-staging.ridanaaz.workers.dev
#
# Checks: /mcp without a token is 401 with a WWW-Authenticate header naming the
# protected-resource metadata; that metadata and the authorization-server
# metadata are 200, and the server accepts Client ID Metadata Documents; the
# sign-in page is 200. A Worker that is down, or serving without auth, fails.
set -euo pipefail

base="${1:?Usage: bash scripts/live-check.sh <https://worker-url>}"
base="${base%/}"
fail=0
check() { # name, condition
  if eval "$2"; then echo "PASS $1"; else echo "FAIL $1"; fail=1; fi
}

# A new Worker can take a few seconds to answer everywhere.
for i in 1 2 3 4 5 6; do
  code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$base/mcp" -H 'content-type: application/json' --data '{}') || code=000
  [ "$code" = "401" ] && break
  sleep 5
done
headers=$(curl -s -D - -o /dev/null -X POST "$base/mcp" -H 'content-type: application/json' --data '{}')
check "POST /mcp without a token is 401" '[ "$code" = "401" ]'
check "401 carries WWW-Authenticate with resource_metadata" 'grep -qi "^www-authenticate:.*resource_metadata" <<<"$headers"'

prm=$(curl -s -w '\n%{http_code}' "$base/.well-known/oauth-protected-resource/mcp")
check "protected-resource metadata is 200" '[ "$(tail -n1 <<<"$prm")" = "200" ]'
check "it names this server's /mcp as the resource" 'grep -q "\"resource\":\"$base/mcp\"" <<<"$prm"'

as=$(curl -s -w '\n%{http_code}' "$base/.well-known/oauth-authorization-server")
check "authorization-server metadata is 200" '[ "$(tail -n1 <<<"$as")" = "200" ]'
check "client_id_metadata_document_supported is true" 'grep -q "\"client_id_metadata_document_supported\":true" <<<"$as"'

check "sign-in page is 200" '[ "$(curl -s -o /dev/null -w "%{http_code}" "$base/sign-in")" = "200" ]'

if [ "$fail" -ne 0 ]; then echo "Live check FAILED for $base"; exit 1; fi
echo "Live check passed for $base"
