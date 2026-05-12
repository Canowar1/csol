#!/usr/bin/env bash
# Workaround for anchor 0.32.1 IDL build bug — manually extract and merge IDL
# segments from the test binary output.
set -euo pipefail

PROGRAM="$1"  # e.g. csol_vault
PROGRAM_DIR="$2"  # e.g. programs/csol-vault
OUT_JSON="$3"
OUT_TS="${4:-}"

cd "$(dirname "$0")/.."

# Build the test binary with idl-build feature
cargo test --no-run --manifest-path "${PROGRAM_DIR}/Cargo.toml" --features idl-build > /tmp/build_${PROGRAM}.log 2>&1

# Find the test binary
TEST_BIN=$(ls -t target/debug/deps/${PROGRAM}-* 2>/dev/null | grep -v "\.d$" | head -1)
if [ -z "$TEST_BIN" ]; then
  echo "ERROR: No test binary found for $PROGRAM"
  exit 1
fi

# Run all __anchor_private_print_idl tests with sequential execution
RAW="/tmp/${PROGRAM}_idl_raw.txt"
"$TEST_BIN" --nocapture --quiet --test-threads=1 __anchor_private_print_idl 2>&1 > "$RAW"

# Use Node to parse + merge IDL segments
node "$(dirname "$0")/merge-idl.mjs" "$RAW" "$PROGRAM" "$OUT_JSON" "$OUT_TS"

echo "✓ IDL: $OUT_JSON"
[ -n "$OUT_TS" ] && echo "✓ Types: $OUT_TS"
