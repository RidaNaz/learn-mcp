#!/usr/bin/env bash
# Step 17: checks the rules in ARCHITECTURE.md by searching the source.
#
#   bash scripts/check-architecture.sh        (from the step folder; CI runs it on every push)
#
# Prints PASS or FAIL per rule, and for every break: the rule, file, line and code.
# Exits 1 if any rule is broken, and ALSO if a folder or file it needs is missing
# or a search itself fails, so a broken check can never pass by finding nothing.
#
# What it CANNOT catch (see ARCHITECTURE.md): code that reaches the driver
# indirectly through an allowed file; a helper fed the WRONG ids (the
# cross-tenant suite catches that at run time); a secret copied into another
# variable and passed or logged; dynamic imports or require(); and input
# fields naming a person or company under another word. It reads text, not
# meaning, and skips comment lines.
set -uo pipefail

cd "$(dirname "$0")/.." || { echo "FAIL: can't find the step folder"; exit 1; }

failed=0
broken() { echo "  FAIL $1 $2"; failed=1; }

# Everything the rules point at must exist, or the check stops here.
for path in src src/db.ts src/tenant.ts src/settings.ts src/server.ts src/index.ts src/auth.ts; do
  [ -e "$path" ] || { echo "FAIL: $path is missing, so the rules can't be checked"; exit 1; }
done

# search PATTERN: every matching line in src/*.ts as file:line:code, comment lines removed.
# grep exits 0 (found), 1 (nothing found) or 2+ (error): only an error stops the check.
search() {
  local out status
  out=$(grep -rnE --include='*.ts' -- "$1" src)
  status=$?
  if [ "$status" -gt 1 ]; then echo "FAIL: the search for '$1' failed (grep exit $status)"; exit 1; fi
  # Drop lines whose code starts with // or * (comments and doc comments).
  printf '%s\n' "$out" | grep -vE '^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)' | grep -v '^$' || true
}

rule() {
  local id="$1" title="$2" hits="$3"
  if [ -z "$hits" ]; then
    echo "PASS $id $title"
  else
    echo "FAIL $id $title"
    while IFS= read -r line; do broken "$id" "$line"; done <<< "$hits"
  fi
}

# A1: only src/db.ts imports pg, sends BEGIN/COMMIT/ROLLBACK, or calls set_config.
a1=$(search "from ['\"]pg['\"]|require\(['\"]pg['\"]\)|['\"\`](BEGIN|COMMIT|ROLLBACK)\b|set_config" | grep -v '^src/db\.ts:' || true)
rule A1 "only src/db.ts opens a transaction or sets the tenant" "$a1"

# A2: Durable Object names only from tenantObjectName(...); never newUniqueId.
a2=$(search "\.(getByName|idFromName|newUniqueId)\(" | grep -v 'tenantObjectName(' || true)
rule A2 "Durable Object names come only from tenantObjectName()" "$a2"

# A3: KV only in src/settings.ts, keys only from tenantKey(...).
a3_outside=$(search "\b(kv|KV|SETTINGS_CACHE|settingsCache)\.(get|put|delete|list|getWithMetadata)\(" | grep -v '^src/settings\.ts:' || true)
a3_keys=$(search "\bkv\.(get|put|delete|list|getWithMetadata)\(" | grep '^src/settings\.ts:' | grep -vE 'kv\.[a-zA-Z]+(<[^>]*>)?\((key\b|tenantKey\()' || true)
# A call that passes `key` is fine only if that key is built by tenantKey in the same file.
if [ -z "$(search "const key = tenantKey\(" | grep '^src/settings\.ts:')" ] && [ -n "$(search "\bkv\.[a-z]+(<[^>]*>)?\(key\b" | grep '^src/settings\.ts:')" ]; then
  a3_keys=$(printf '%s\n%s' "$a3_keys" "src/settings.ts: a KV call uses \`key\`, but no \`const key = tenantKey(...)\` builds it")
fi
rule A3 "KV only in src/settings.ts, with keys from tenantKey()" "$(printf '%s\n%s' "$a3_outside" "$a3_keys" | grep -v '^$' || true)"

# A4: secrets read only in src/index.ts and src/auth.ts (secrets.d.ts only declares their types).
a4=$(search "BETTER_AUTH_SECRET|CONFIRM_STATE_KEY" | grep -vE '^src/(index|auth|secrets\.d)\.ts:' || true)
rule A4 "secrets are read only in src/index.ts and src/auth.ts" "$a4"

# A5: no tool input field names a company or a person. Only the files that
# define tool input schemas (they mention inputSchema) are searched: queue
# messages and Workflow params MUST carry orgId and userId (the tenant envelope).
tool_files=$(grep -rlE --include='*.ts' 'inputSchema' src); status=$?
if [ "$status" -gt 1 ] || [ -z "$tool_files" ]; then echo "FAIL: found no file with tool input schemas (grep exit $status)"; exit 1; fi
a5=$(search "\b(orgId|org_id|userId|user_id|tenantId|tenant_id)['\"]?[[:space:]]*:[[:space:]]*z\." | grep -F -f <(printf '%s:\n' $tool_files) || true)
rule A5 "no tool input schema has an orgId or userId field" "$a5"

if [ "$failed" -ne 0 ]; then
  echo
  echo "Architecture check FAILED: see ARCHITECTURE.md for each rule and why it exists."
  exit 1
fi
echo
echo "Architecture check passed: 5 rules."
