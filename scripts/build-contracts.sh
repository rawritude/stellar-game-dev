#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "==> Building HEX & DAGGER Soroban Smart Contracts (wasm32v1-none)..."
stellar contract build

WASM_DIR="$ROOT_DIR/target/wasm32v1-none/release"
CONTRACTS=(
  "realm_gold"
  "realm_assets"
  "rift_oracle"
  "zk_veil"
  "realm_core"
)

echo ""
echo "==> Compiled WASM Artifacts:"
for c in "${CONTRACTS[@]}"; do
  wasm="$WASM_DIR/${c}.wasm"
  if [[ ! -f "$wasm" ]]; then
    echo "ERROR: Missing expected WASM artifact: $wasm" >&2
    exit 1
  fi
  size=$(stat -c%s "$wasm")
  printf "  %-16s %7d bytes  (%s)\n" "${c}.wasm" "$size" "$wasm"
done
echo "==> All 5 contracts built successfully!"
