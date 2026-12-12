#!/usr/bin/env bash
# Fails if anything that looks like a real Stripe / Meta / Anthropic / Supabase secret
# is present in the given paths (source tree, build products, logs).
set -euo pipefail
PATTERN='(sk|rk)_live_[0-9A-Za-z]{20,}|sk_test_[0-9A-Za-z]{24,}|whsec_[0-9A-Za-z]{30,}|EAA[A-Za-z0-9]{60,}|sk-ant-[A-Za-z0-9_-]{30,}|sb_secret_[A-Za-z0-9_-]{20,}|"role"\s*:\s*"service_role"'
status=0
for p in "$@"; do
  if [ -d "$p" ]; then
    if grep -rIEn --exclude-dir=.git --exclude-dir=node_modules --exclude=secret-scan.sh "$PATTERN" "$p"; then status=1; fi
    # Binary files (compiled apps): scan printable strings.
    while IFS= read -r -d '' f; do
      if strings "$f" 2>/dev/null | grep -Eq "$PATTERN"; then echo "Possible secret in binary: $f"; status=1; fi
    done < <(find "$p" -type f -size -200M \( -perm -u+x -o -name '*.dylib' -o -name '*.plist' \) -not -path '*/.git/*' -not -path '*/node_modules/*' -print0)
  elif [ -f "$p" ]; then
    if strings "$p" | grep -Eq "$PATTERN"; then echo "Possible secret in file: $p"; status=1; fi
  fi
done
if [ $status -ne 0 ]; then echo "Secret scan FAILED"; else echo "Secret scan passed: no secret-shaped values found."; fi
exit $status
