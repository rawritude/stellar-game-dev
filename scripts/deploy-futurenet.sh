#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NETWORK="futurenet"
RPC_URL="${FUTURENET_RPC_URL:-https://rpc-futurenet.stellar.org}"
NETWORK_PASSPHRASE="${FUTURENET_PASSPHRASE:-Test SDF Future Network ; October 2022}"
FRIENDBOT_URL="${FUTURENET_FRIENDBOT_URL:-https://friendbot-futurenet.stellar.org}"

IDENTITY="${STELLAR_IDENTITY:-hex-dagger-futurenet-deployer}"
BASE_URI="${ASSETS_BASE_URI:-https://hexanddagger.game/meta/}"
REALM_ID="${REALM_ID:-1}"
SPEED_BPS="${REALM_SPEED_BPS:-60000}"
REALM_SEED="${REALM_SEED:-4242424242424242424242424242424242424242424242424242424242424242}"
SKIP_BUILD="${SKIP_BUILD:-0}"
SKIP_VKEYS="${SKIP_VKEYS:-0}"

# Default BLS12-381 G2 generator (override with DRAND_PUBKEY_G2_HEX for live drand quicknet uncompressed G2 pubkey)
DEFAULT_G2_HEX="13e02b6052719f607dacd3a088274f65596bd0d09920b61ab5da61bbdc7f5049334cf11213945d57e5ac7d055d042b7e024aa2b2f08f0a91260805272dc51051c6e47ad4fa403b02b4510b647ae3d1770bac0326a805bbefd48056c8c121bdb80606c4a02ea734cc32acd2b02bc28b99cb3e287e85a763af267492ab572e99ab3f370d275cec1da1aaa9075ff05f79be0ce5d527727d6e118cc9cdc6da2e351aadfd9baa8cbdd3a76d429a695160d12c923ac9cc3baca289e193548608b82801"
DRAND_PUBKEY_G2_HEX="${DRAND_PUBKEY_G2_HEX:-$DEFAULT_G2_HEX}"

echo "==> Step 0: Configuring Stellar Futurenet network profile ($RPC_URL)..."
stellar network add "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" \
  --overwrite >/dev/null 2>&1 || \
stellar network add "$NETWORK" \
  --rpc-url "$RPC_URL" \
  --network-passphrase "$NETWORK_PASSPHRASE" >/dev/null 2>&1 || true

if [ "$SKIP_BUILD" != "1" ]; then
  echo ""
  echo "==> Step 1: Building all 5 Soroban contracts..."
  "$ROOT_DIR/scripts/build-contracts.sh"
else
  echo ""
  echo "==> Step 1: Skipping contract build (SKIP_BUILD=1)."
fi

WASM_DIR="$ROOT_DIR/target/wasm32v1-none/release"

echo ""
echo "==> Step 2: Ensuring Stellar identity '$IDENTITY' exists and is funded on '$NETWORK'..."
if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  stellar keys generate "$IDENTITY" --network "$NETWORK" --fund || {
    echo "    CLI funding unavailable; attempting Futurenet Friendbot directly..."
    ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
    curl -fsS "${FRIENDBOT_URL}?addr=${ADMIN_ADDR}" >/dev/null
  }
fi
ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
echo "    Deployer / Admin: $ADMIN_ADDR"

echo ""
echo "==> Step 3: Deploying contracts to $NETWORK (Project Thruput preview)..."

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
echo "==> Step 4: Wiring minter permissions on realm-gold & realm-assets..."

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

VKEYS_UPLOADED="false"
if [ "$SKIP_VKEYS" != "1" ]; then
  echo ""
  echo "==> Step 5: Uploading Circom BN254 Groth16 verification keys to zk-veil..."

  upload_vk() {
    local circuit_id="$1"
    local circuit_name="$2"
    local vk_file="$ROOT_DIR/circuits/build/vkeys/${circuit_name}_vk.json"

    if [ ! -f "$vk_file" ]; then
      echo "    [WARN] Missing vkey file: $vk_file (run 'pnpm build:circuits' first). Skipping."
      return 1
    fi

    local vk_json
    vk_json=$(node --input-type=module -e "
      import { readFileSync } from 'node:fs';
      import { encodeVerifyingKeyForSoroban } from './packages/stellar-bridge/src/index.ts';
      const raw = JSON.parse(readFileSync(process.argv[1], 'utf8'));
      const enc = encodeVerifyingKeyForSoroban(raw);
      process.stdout.write(JSON.stringify({
        alpha_g1: enc.alpha.hex,
        beta_g2: enc.beta.hex,
        gamma_g2: enc.gamma.hex,
        delta_g2: enc.delta.hex,
        ic: enc.ic.map((pt) => pt.hex),
      }));
    " "$vk_file")

    stellar contract invoke \
      --id "$ZK_VEIL_ID" \
      --source "$IDENTITY" \
      --network "$NETWORK" \
      -- set_vk \
      --circuit_id "$circuit_id" \
      --vk "$vk_json"
    echo "    zk-veil vkey [$circuit_id] $circuit_name uploaded"
  }

  if upload_vk 0 "garrison_commit" \
    && upload_vk 1 "scout_response" \
    && upload_vk 2 "stealth_march"; then
    VKEYS_UPLOADED="true"
  fi
else
  echo ""
  echo "==> Step 5: Skipping Circom vkey upload (SKIP_VKEYS=1)."
fi

echo ""
echo "==> Step 6: Initializing Shard I (Blitz Realm #$REALM_ID)..."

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
  "rpcUrl": "$RPC_URL",
  "networkPassphrase": "$NETWORK_PASSPHRASE",
  "friendbotUrl": "$FRIENDBOT_URL",
  "thruputPreview": true,
  "admin": "$ADMIN_ADDR",
  "realmId": $REALM_ID,
  "speedBps": $SPEED_BPS,
  "vkeysUploaded": $VKEYS_UPLOADED,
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
echo "==> Futurenet deployment complete! Manifest saved to $OUT_JSON"
cat "$OUT_JSON"
