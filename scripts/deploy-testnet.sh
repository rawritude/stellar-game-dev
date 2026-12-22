#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NETWORK="${STELLAR_NETWORK:-testnet}"
IDENTITY="${STELLAR_IDENTITY:-hex-dagger-deployer}"
BASE_URI="${ASSETS_BASE_URI:-https://hexanddagger.game/meta/}"
REALM_ID="${REALM_ID:-1}"
SPEED_BPS="${REALM_SPEED_BPS:-60000}"
REALM_SEED="${REALM_SEED:-4242424242424242424242424242424242424242424242424242424242424242}"

# Default BLS12-381 G2 generator (override with DRAND_PUBKEY_G2_HEX for live drand quicknet uncompressed G2 pubkey)
DEFAULT_G2_HEX="13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801"
DRAND_PUBKEY_G2_HEX="${DRAND_PUBKEY_G2_HEX:-$DEFAULT_G2_HEX}"

echo "==> Step 1: Building all 5 Soroban contracts..."
"$ROOT_DIR/scripts/build-contracts.sh"

WASM_DIR="$ROOT_DIR/target/wasm32v1-none/release"

echo ""
echo "==> Step 2: Ensuring Stellar identity '$IDENTITY' exists on '$NETWORK'..."
if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  stellar keys generate "$IDENTITY" --network "$NETWORK" --fund
fi
ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
echo "    Deployer / Admin: $ADMIN_ADDR"

echo ""
echo "==> Step 3: Deploying contracts to $NETWORK..."

GOLD_ID=$(stellar contract deploy \
  --wasm "$WASM_DIR/realm_gold.wasm" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- \
  --admin "$ADMIN_ADDR")
echo "    realm-gold   : $GOLD_ID"

ASSETS_ID=$(stellar contract deploy \
  --wasm "$WASM_DIR/realm_assets.wasm" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- \
  --admin "$ADMIN_ADDR" \
  --base_uri "$BASE_URI")
echo "    realm-assets : $ASSETS_ID"

ORACLE_ID=$(stellar contract deploy \
  --wasm "$WASM_DIR/rift_oracle.wasm" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- \
  --admin "$ADMIN_ADDR" \
  --pubkey_g2 "$DRAND_PUBKEY_G2_HEX" \
  --dst "")
echo "    rift-oracle  : $ORACLE_ID"

ZK_VEIL_ID=$(stellar contract deploy \
  --wasm "$WASM_DIR/zk_veil.wasm" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- \
  --admin "$ADMIN_ADDR")
echo "    zk-veil      : $ZK_VEIL_ID"

CORE_ID=$(stellar contract deploy \
  --wasm "$WASM_DIR/realm_core.wasm" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- \
  --admin "$ADMIN_ADDR" \
  --gold_token "$GOLD_ID" \
  --assets_nft "$ASSETS_ID" \
  --rift_oracle "$ORACLE_ID" \
  --zk_veil "$ZK_VEIL_ID")
echo "    realm-core   : $CORE_ID"

echo ""
echo "==> Step 4: Wiring minter permissions & initializing Blitz Realm #$REALM_ID..."

stellar contract invoke \
  --id "$GOLD_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- set_minter --minter "$CORE_ID" --allowed true

stellar contract invoke \
  --id "$ASSETS_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- set_minter --minter "$CORE_ID" --allowed true

stellar contract invoke \
  --id "$CORE_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- init_realm \
  --admin "$ADMIN_ADDR" \
  --realm_id "$REALM_ID" \
  --speed_bps "$SPEED_BPS" \
  --seed "$REALM_SEED"

mkdir -p "$ROOT_DIR/deployments"
OUT_JSON="$ROOT_DIR/deployments/${NETWORK}.json"
cat > "$OUT_JSON" <<EOF
{
  "network": "$NETWORK",
  "admin": "$ADMIN_ADDR",
  "realmId": $REALM_ID,
  "speedBps": $SPEED_BPS,
  "contracts": {
    "realmGold": "$GOLD_ID",
    "realmAssets": "$ASSETS_ID",
    "riftOracle": "$ORACLE_ID",
    "zkVeil": "$ZK_VEIL_ID",
    "realmCore": "$CORE_ID"
  }
}
EOF

echo ""
echo "==> Deployment complete! Manifest saved to $OUT_JSON"
cat "$OUT_JSON"
