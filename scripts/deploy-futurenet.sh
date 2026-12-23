#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

NETWORK="${STELLAR_NETWORK:-futurenet}"
RPC_URL="${STELLAR_RPC_URL:-${FUTURENET_RPC_URL:-https://rpc-futurenet.stellar.org}}"
NETWORK_PASSPHRASE="${FUTURENET_PASSPHRASE:-Test SDF Future Network ; October 2022}"
FRIENDBOT_URL="${FUTURENET_FRIENDBOT_URL:-https://friendbot-futurenet.stellar.org}"
EXPLORER_BASE="${STELLAR_EXPLORER_BASE:-https://stellar.expert/explorer/futurenet}"
IDENTITY="${STELLAR_IDENTITY:-hex-dagger-futurenet-deployer}"
BASE_URI="${ASSETS_BASE_URI:-https://hexanddagger.game/meta/}"
REALM_ID="${REALM_ID:-1}"
SPEED_BPS="${REALM_SPEED_BPS:-60000}"
REALM_SEED="${REALM_SEED:-4242424242424242424242424242424242424242424242424242424242424242}"
SKIP_BUILD="${SKIP_BUILD:-0}"
SKIP_VKEYS="${SKIP_VKEYS:-0}"
SKIP_VERIFY="${SKIP_VERIFY:-0}"

# Official League of Entropy drand quicknet BLS12-381 G2 group public key (uncompressed 192B: X_c1 || X_c0 || Y_c1 || Y_c0)
DRAND_QUICKNET_G2_HEX="03cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a01a714f2edb74119a2f2b0d5a7c75ba902d163700a61bc224ededd8e63aef7be1aaf8e93d7a9718b047ccddb3eb5d68b0e5db2b6bfbb01c867749cadffca88b36c24f3012ba09fc4d3022c5c37dce0f977d3adb5d183c7477c442b1f04515273"
DRAND_PUBKEY_G2_HEX="${DRAND_PUBKEY_G2_HEX:-$DRAND_QUICKNET_G2_HEX}"
# Hex encoding of "BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_"
DRAND_DST_HEX="${DRAND_DST_HEX:-424c535f5349475f424c53313233383147315f584d443a5348412d3235365f535357555f524f5f4e554c5f}"

# Helper: extract the 64-hex transaction hash from stellar CLI stderr logs
extract_tx_hash() {
  local logfile="$1"
  python3 - "$logfile" <<'PY'
import re, sys
txt = open(sys.argv[1], 'r', encoding='utf-8', errors='replace').read()
m = re.search(r'(?:Signing transaction:\s*|tx\s+hash[:\s]+|transaction/\s*)([0-9a-fA-F]{64})', txt)
if not m:
    # fallback: any standalone 64-char lowercase hex token after "Signing" or "Submitting"
    m = re.search(r'\b([0-9a-f]{64})\b', txt)
print(m.group(1) if m else '')
PY
}

# Helper: run stellar contract invoke capturing stdout & stderr (and returning tx hash in LAST_TX_HASH)
LAST_TX_HASH=""
LAST_RESULT=""
invoke_tx() {
  local label="$1"
  shift
  local errfile
  errfile="$(mktemp)"
  local out
  if ! out=$(stellar contract invoke "$@" 2>"$errfile"); then
    echo "    [ERROR] $label failed:" >&2
    cat "$errfile" >&2
    rm -f "$errfile"
    exit 1
  fi
  LAST_RESULT="$out"
  LAST_TX_HASH="$(extract_tx_hash "$errfile")"
  rm -f "$errfile"
  if [ -n "$LAST_TX_HASH" ]; then
    echo "    $label tx: $LAST_TX_HASH"
  else
    echo "    $label ok (result: $out)"
  fi
}

echo "==> Step 0: Verifying Stellar Futurenet network profile ($RPC_URL)..."
if ! stellar network info --network "$NETWORK" >/dev/null 2>&1; then
  stellar network add "$NETWORK" \
    --rpc-url "$RPC_URL" \
    --network-passphrase "$NETWORK_PASSPHRASE" >/dev/null 2>&1 || true
fi

if [ "$SKIP_BUILD" != "1" ]; then
  echo ""
  echo "==> Step 1: Building all 5 Soroban contracts..."
  "$ROOT_DIR/scripts/build-contracts.sh"
else
  echo ""
  echo "==> Step 1: Skipping contract build (SKIP_BUILD=1)."
fi

WASM_DIR="$ROOT_DIR/target/wasm32v1-none/release"
for name in realm_gold realm_assets rift_oracle zk_veil realm_core; do
  if [ ! -f "$WASM_DIR/${name}.wasm" ]; then
    echo "ERROR: Missing WASM artifact: $WASM_DIR/${name}.wasm" >&2
    exit 1
  fi
done

echo ""
echo "==> Step 2: Ensuring Stellar identity '$IDENTITY' exists and is funded on '$NETWORK'..."
if ! stellar keys address "$IDENTITY" >/dev/null 2>&1; then
  stellar keys generate "$IDENTITY" --network "$NETWORK" --fund || {
    echo "    CLI funding unavailable; ensuring key exists and attempting Futurenet Friendbot directly..."
    stellar keys address "$IDENTITY" >/dev/null 2>&1 || stellar keys generate "$IDENTITY" --network "$NETWORK"
    ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
    curl -fsS "${FRIENDBOT_URL}?addr=${ADMIN_ADDR}" >/dev/null
  }
fi
ADMIN_ADDR="$(stellar keys address "$IDENTITY")"
if ! stellar keys fund "$IDENTITY" --network "$NETWORK" >/dev/null 2>&1; then
  # Already funded accounts may return non-zero from friendbot; ignore if account already exists on-chain
  curl -fsS "${FRIENDBOT_URL}?addr=${ADMIN_ADDR}" >/dev/null 2>&1 || true
fi
echo "    Deployer / Admin: $ADMIN_ADDR"

echo ""
echo "==> Step 3: Deploying all 5 contracts to $NETWORK (Project Thruput preview)..."

if [ -n "${EXISTING_GOLD_ID:-}" ]; then
  GOLD_ID="$EXISTING_GOLD_ID"
  echo "    realm_gold   : $GOLD_ID (reused)"
else
  GOLD_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/realm_gold.wasm" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    -- \
    --admin "$ADMIN_ADDR")
  echo "    realm_gold   : $GOLD_ID"
fi

if [ -n "${EXISTING_ASSETS_ID:-}" ]; then
  ASSETS_ID="$EXISTING_ASSETS_ID"
  echo "    realm_assets : $ASSETS_ID (reused)"
else
  ASSETS_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/realm_assets.wasm" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    -- \
    --admin "$ADMIN_ADDR" \
    --base_uri "$BASE_URI")
  echo "    realm_assets : $ASSETS_ID"
fi

if [ -n "${EXISTING_ORACLE_ID:-}" ]; then
  ORACLE_ID="$EXISTING_ORACLE_ID"
  echo "    rift_oracle  : $ORACLE_ID (reused)"
else
  ORACLE_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/rift_oracle.wasm" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    -- \
    --admin "$ADMIN_ADDR" \
    --pubkey_g2 "$DRAND_PUBKEY_G2_HEX" \
    --dst "$DRAND_DST_HEX")
  echo "    rift_oracle  : $ORACLE_ID"
fi

if [ -n "${EXISTING_ZK_VEIL_ID:-}" ]; then
  ZK_VEIL_ID="$EXISTING_ZK_VEIL_ID"
  echo "    zk_veil      : $ZK_VEIL_ID (reused)"
else
  ZK_VEIL_ID=$(stellar contract deploy \
    --wasm "$WASM_DIR/zk_veil.wasm" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    -- \
    --admin "$ADMIN_ADDR")
  echo "    zk_veil      : $ZK_VEIL_ID"
fi

if [ -n "${EXISTING_CORE_ID:-}" ]; then
  CORE_ID="$EXISTING_CORE_ID"
  echo "    realm_core   : $CORE_ID (reused)"
else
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
  echo "    realm_core   : $CORE_ID"
fi

echo ""
echo "==> Step 4: Wiring minter permissions & initializing Shard I (Realm #$REALM_ID)..."

invoke_tx "realm_gold::set_minter" \
  --id "$GOLD_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- set_minter --minter "$CORE_ID" --allowed true

invoke_tx "realm_assets::set_minter" \
  --id "$ASSETS_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- set_minter --minter "$CORE_ID" --allowed true

invoke_tx "realm_core::init_realm" \
  --id "$CORE_ID" \
  --source "$IDENTITY" \
  --network "$NETWORK" \
  -- init_realm \
  --admin "$ADMIN_ADDR" \
  --realm_id "$REALM_ID" \
  --speed_bps "$SPEED_BPS" \
  --seed "$REALM_SEED"
REALM_INIT_TX_HASH="$LAST_TX_HASH"

VKEYS_UPLOADED_JSON="[]"
if [ "$SKIP_VKEYS" != "1" ]; then
  echo ""
  echo "==> Step 5: Uploading 3 real Circom BN254 Groth16 verification keys to zk_veil..."

  upload_vk() {
    local circuit_id="$1"
    local circuit_name="$2"
    local vk_file="$ROOT_DIR/circuits/build/vkeys/${circuit_name}_vk.json"

    if [ ! -f "$vk_file" ]; then
      echo "    [ERROR] Missing vkey file: $vk_file" >&2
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

    invoke_tx "zk_veil::set_vk[$circuit_id:$circuit_name]" \
      --id "$ZK_VEIL_ID" \
      --source "$IDENTITY" \
      --network "$NETWORK" \
      -- set_vk \
      --circuit_id "$circuit_id" \
      --vk "$vk_json"
  }

  upload_vk 0 "garrison_commit"
  upload_vk 1 "scout_response"
  upload_vk 2 "stealth_march"
  VKEYS_UPLOADED_JSON='["garrison_commit", "scout_response", "stealth_march"]'
else
  echo ""
  echo "==> Step 5: Skipping Circom vkey upload (SKIP_VKEYS=1)."
fi

DRAND_ROUND="null"
DRAND_TX_HASH=""
GROTH16_VERIFIED="false"
GROTH16_TX_HASH=""

if [ "$SKIP_VERIFY" != "1" ]; then
  echo ""
  echo "==> Step 6: Running live on-chain cryptographic verifications on $NETWORK..."

  # 6a. Real League of Entropy drand-quicknet BLS12-381 pulse -> rift_oracle::submit_drand_pulse
  echo "    6a. Fetching live drand-quicknet pulse via packages/stellar-bridge..."
  DRAND_INFO=$(node --input-type=module -e "
    import { fetchLatestDrandPulse, encodeDrandPulseForSoroban } from './packages/stellar-bridge/src/index.ts';
    const pulse = await fetchLatestDrandPulse({ timeoutMs: 8000 });
    if (pulse.source !== 'drand-quicknet') {
      throw new Error('Expected live drand-quicknet pulse, got: ' + pulse.source);
    }
    const enc = encodeDrandPulseForSoroban(pulse);
    if (!enc.signatureG1UncompressedHex) {
      throw new Error('Failed to decompress drand BLS12-381 G1 signature');
    }
    process.stdout.write(JSON.stringify({
      round: enc.round,
      signatureG1Hex: enc.signatureG1UncompressedHex,
      randomnessHex: enc.randomnessHex,
    }));
  ")
  DRAND_ROUND=$(echo "$DRAND_INFO" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.round);")
  DRAND_SIG_HEX=$(echo "$DRAND_INFO" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.signatureG1Hex);")
  DRAND_RAND_HEX=$(echo "$DRAND_INFO" | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.randomnessHex);")
  echo "        round=$DRAND_ROUND randomness=$DRAND_RAND_HEX"

  invoke_tx "rift_oracle::submit_drand_pulse($DRAND_ROUND)" \
    --id "$ORACLE_ID" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    -- submit_drand_pulse \
    --round "$DRAND_ROUND" \
    --signature_g1 "$DRAND_SIG_HEX"
  DRAND_TX_HASH="$LAST_TX_HASH"
  echo "        on-chain verified randomness: $LAST_RESULT"

  # 6b. Real Circom BN254 Groth16 proof fixture -> zk_veil::verify_proof (--send yes)
  echo "    6b. Submitting real Circom BN254 Groth16 proof (garrison_commit) to zk_veil::verify_proof..."
  FIXTURE_PATH="$ROOT_DIR/contracts/zk-veil/tests/circom_groth16_fixture.json"
  PROOF_JSON=$(node -e "
    const f = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
    process.stdout.write(JSON.stringify(f.proof));
  " "$FIXTURE_PATH")
  PUB_INPUTS_JSON=$(node -e "
    const f = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
    process.stdout.write(JSON.stringify(f.publicSignalsDecimal));
  " "$FIXTURE_PATH")

  invoke_tx "zk_veil::verify_proof(garrison_commit)" \
    --id "$ZK_VEIL_ID" \
    --source "$IDENTITY" \
    --network "$NETWORK" \
    --send yes \
    -- verify_proof \
    --circuit_id 0 \
    --proof "$PROOF_JSON" \
    --public_inputs "$PUB_INPUTS_JSON"
  GROTH16_TX_HASH="$LAST_TX_HASH"
  if echo "$LAST_RESULT" | grep -qi "true"; then
    GROTH16_VERIFIED="true"
  else
    echo "    [ERROR] Expected verify_proof to return true, got: $LAST_RESULT" >&2
    exit 1
  fi
  echo "        on-chain verify_proof result: $LAST_RESULT"
else
  echo ""
  echo "==> Step 6: Skipping live cryptographic verification txs (SKIP_VERIFY=1)."
fi

DEPLOYED_AT="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"
mkdir -p "$ROOT_DIR/deployments"
OUT_JSON="$ROOT_DIR/deployments/${NETWORK}.json"
cat > "$OUT_JSON" <<EOF
{
  "network": "$NETWORK",
  "rpcUrl": "$RPC_URL",
  "explorerBase": "$EXPLORER_BASE",
  "deployedAt": "$DEPLOYED_AT",
  "deployer": "$ADMIN_ADDR",
  "contracts": {
    "realm_gold": "$GOLD_ID",
    "realm_assets": "$ASSETS_ID",
    "rift_oracle": "$ORACLE_ID",
    "zk_veil": "$ZK_VEIL_ID",
    "realm_core": "$CORE_ID"
  },
  "verifications": {
    "vkeysUploaded": $VKEYS_UPLOADED_JSON,
    "drandRound": $DRAND_ROUND,
    "drandTxHash": "$DRAND_TX_HASH",
    "groth16VerifiedOnChain": $GROTH16_VERIFIED,
    "groth16TxHash": "$GROTH16_TX_HASH",
    "realmInitTxHash": "$REALM_INIT_TX_HASH"
  }
}
EOF

echo ""
echo "==> Futurenet deployment complete! Manifest saved to $OUT_JSON"
cat "$OUT_JSON"
