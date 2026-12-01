#!/usr/bin/env bash
# check-escrow-error-codes.sh
#
# Verify that the EscrowError enum, README table, NEXT_CODE value, and
# append-only discriminant history remain consistent.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
LIB="$REPO_ROOT/contracts/escrow/src/lib.rs"
README="$REPO_ROOT/README.md"
HISTORY="$REPO_ROOT/contracts/escrow/error-codes.txt"

# Extract "VariantName = N" pairs in declaration order. Strip CR characters
# so this also works when the files have Windows line endings in a worktree.
enum_codes() {
  sed 's/\r$//' "$LIB" \
    | sed -n '/^pub enum EscrowError/,/^}/s/^[[:space:]]*\([A-Za-z][A-Za-z0-9_]*\)[[:space:]]*=[[:space:]]*\([0-9][0-9]*\).*/\2 \1/p'
}

readme_codes() {
  sed 's/\r$//' "$README" \
    | grep -E '^\| *[0-9]+ *\| *`[A-Za-z][A-Za-z0-9_]*`' \
    | sed -E 's/^\| *([0-9]+) *\| *`([A-Za-z][A-Za-z0-9_]*)`.*/\1 \2/' \
    | sort -n
}

history_codes() {
  sed 's/\r$//' "$HISTORY" \
    | grep -vE '^[[:space:]]*(#|$)' \
    | sort -n
}

DECLARED=$(enum_codes)
if [ -z "$DECLARED" ]; then
  echo "✗ No EscrowError discriminants found in $LIB"
  exit 1
fi

ENUM=$(printf '%s\n' "$DECLARED" | sort -n)
README_TABLE=$(readme_codes)
HISTORY_TABLE=$(history_codes)
FAIL=0

NEXT_CODE=$(sed 's/\r$//' "$LIB" | sed -nE 's|^// NEXT_CODE:[[:space:]]*([0-9]+).*|\1|p' | head -n1)
MAX_CODE=$(printf '%s\n' "$ENUM" | awk 'END { print $1 + 0 }')
HISTORY_MAX=$(printf '%s\n' "$HISTORY_TABLE" | awk 'END { print $1 + 0 }')

if [ -z "$NEXT_CODE" ]; then
  echo "✗ '// NEXT_CODE: N' comment not found in $LIB"
  FAIL=1
elif [ "$NEXT_CODE" -ne $((MAX_CODE + 1)) ] || [ "$NEXT_CODE" -le "$HISTORY_MAX" ]; then
  echo "✗ NEXT_CODE is $NEXT_CODE but must be $(( (MAX_CODE > HISTORY_MAX ? MAX_CODE : HISTORY_MAX) + 1 )) (highest enum discriminant: $MAX_CODE, highest historical code: $HISTORY_MAX)."
  FAIL=1
fi

DUPES=$(printf '%s\n' "$ENUM" | awk '{ print $1 }' | uniq -d)
if [ -n "$DUPES" ]; then
  echo "✗ Duplicate EscrowError discriminant(s): $DUPES"
  FAIL=1
fi

# Each historical code must have one stable variant name, with no duplicate
# assignments in the registry.
HISTORY_DUPES=$(printf '%s\n' "$HISTORY_TABLE" | awk '{ print $1 }' | uniq -d)
if [ -n "$HISTORY_DUPES" ]; then
  echo "✗ Duplicate historical discriminant(s): $HISTORY_DUPES"
  FAIL=1
fi

while read -r code name; do
  [ -z "$code" ] && continue
  prev=$(printf '%s\n' "$HISTORY_TABLE" | awk -v c="$code" '$1 == c { print $2 }')
  if [ -z "$prev" ]; then
    echo "✗ Code $code ($name) is missing from $HISTORY; append '$code $name' to it."
    FAIL=1
  elif [ "$prev" != "$name" ]; then
    echo "✗ Code $code is reused: now '$name', previously '$prev'. Codes must never be reused."
    FAIL=1
  fi
done <<EOF
$ENUM
EOF

# The enum remains sequential and append-only, in declaration order.
COUNT=$(printf '%s\n' "$DECLARED" | wc -l | tr -d ' ')
DECLARED_CODES=$(printf '%s\n' "$DECLARED" | awk '{ print $1 }')
EXPECTED_CODES=$(seq 1 "$COUNT")
if [ "$DECLARED_CODES" != "$EXPECTED_CODES" ]; then
  echo "✗ EscrowError codes must be numbered 1..$COUNT in declaration order (append-only, no gaps or reuse)."
  printf '%s\n' "$DECLARED"
  FAIL=1
fi

if [ "$NEXT_CODE" != "$((COUNT + 1))" ]; then
  echo "✗ NEXT_CODE comment in lib.rs is '${NEXT_CODE}', expected $((COUNT + 1))."
  FAIL=1
fi

if [ "$ENUM" != "$README_TABLE" ]; then
  echo "✗ EscrowError codes do not match the README 'Error Codes' table."
  echo "--- enum (contracts/escrow/src/lib.rs)"
  echo "+++ README.md Error Codes table"
  diff <(printf '%s\n' "$ENUM") <(printf '%s\n' "$README_TABLE") || true
  FAIL=1
fi

if [ "$FAIL" -ne 0 ]; then
  exit 1
fi

echo "✓ NEXT_CODE ($NEXT_CODE), README table, and discriminant history are consistent."
