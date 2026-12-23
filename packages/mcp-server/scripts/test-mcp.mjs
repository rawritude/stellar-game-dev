import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');
const tsxBin = path.join(pkgRoot, 'node_modules', '.bin', 'tsx');
const entryPath = path.join(pkgRoot, 'src', 'index.ts');
const nodeUrl = process.env.HEX_NODE_URL ?? 'http://localhost:3001';

const EXPECTED_TOOLS = [
  'get_realm_overview',
  'list_shards',
  'switch_shard',
  'claim_stronghold',
  'upgrade_structure',
  'recruit_monsters',
  'harvest_all',
  'seal_zk_garrison',
  'zk_scout_tile',
  'launch_stealth_march',
  'delve_or_extract_rift',
  'diplomacy_and_bounties',
  'fund_testnet_wallet',
  'get_onchain_status',
  'anchor_onchain_action',
  'explore_fog',
  'get_grand_ladder',
];

function parseToolJson(result, label) {
  assert.ok(!result.isError, `${label} returned isError=true: ${JSON.stringify(result.content)}`);
  const textBlock = result.content?.find((c) => c.type === 'text');
  assert.ok(textBlock && typeof textBlock.text === 'string', `${label} missing text content`);
  return { data: JSON.parse(textBlock.text), byteSize: Buffer.byteLength(textBlock.text, 'utf8') };
}

async function main() {
  const transport = new StdioClientTransport({
    command: tsxBin,
    args: [entryPath],
    env: {
      ...process.env,
      HEX_NODE_URL: nodeUrl,
      HEX_CALLSIGN: process.env.HEX_CALLSIGN ?? 'MCP-SmokeTest',
      HEX_REALM_ID: process.env.HEX_REALM_ID ?? '1',
    },
    stderr: 'inherit',
  });

  const client = new Client({
    name: 'hex-dagger-mcp-smoke-test',
    version: '0.1.0',
  });

  try {
    await client.connect(transport);

    // 1. Verify all 17 tools are exposed
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name);
    assert.equal(names.length, EXPECTED_TOOLS.length, `Expected ${EXPECTED_TOOLS.length} tools, got ${names.length}: ${names.join(', ')}`);
    for (const expected of EXPECTED_TOOLS) {
      assert.ok(names.includes(expected), `Missing expected tool: ${expected}`);
    }
    console.log(`[PASS] listTools(): ${names.length} tools registered`);
    for (const name of names) {
      console.log(`       - ${name}`);
    }

    // 2. Call list_shards
    const shardsRes = await client.callTool({ name: 'list_shards', arguments: {} });
    const shards = parseToolJson(shardsRes, 'list_shards');
    assert.equal(shards.data.ok, true, 'list_shards ok !== true');
    assert.ok(Array.isArray(shards.data.shards) && shards.data.shards.length >= 1, 'Expected at least 1 live shard');
    console.log(
      `[PASS] list_shards(): ${shards.data.shardCount} shards live (active=${shards.data.activeRealmId}, ${shards.byteSize} bytes)`,
    );
    for (const s of shards.data.shards) {
      console.log(
        `       - shard ${s.realmId}: "${s.name}" | ${s.ownedTileCount}/${s.totalTiles} owned | ${s.lordCount} lords | ${s.activeRiftCount} rifts`,
      );
    }

    // 3. Call get_realm_overview
    const overviewRes = await client.callTool({ name: 'get_realm_overview', arguments: {} });
    const overview = parseToolJson(overviewRes, 'get_realm_overview');
    const ov = overview.data;
    assert.equal(ov.ok, true, 'get_realm_overview ok !== true');
    assert.equal(ov.you.registered, true, 'Agent should be auto-registered on first tool call');
    assert.ok(ov.you.address?.startsWith('G'), 'Expected Stellar G... public key');
    assert.ok(ov.drand?.round > 0, 'Expected positive drand round');
    assert.ok(Array.isArray(ov.activeRifts), 'Expected activeRifts array');
    assert.ok(Array.isArray(ov.nearbyNeutralHexes), 'Expected nearbyNeutralHexes array');
    assert.ok(overview.byteSize < 25_000, `Expected compact overview (<25KB), got ${overview.byteSize} bytes`);

    console.log(
      `[PASS] get_realm_overview(): wallet=${ov.you.address} callsign="${ov.you.callsign}" gold=${ov.you.gold} essence=${ov.you.essence} rifts=${ov.activeRifts.length} neutrals=${ov.nearbyNeutralHexes.length} rivalKeeps=${ov.rivalKeeps.length} drand=#${ov.drand.round} (${overview.byteSize} bytes)`,
    );

    // 4. Call get_onchain_status live against Stellar Testnet via World Node
    const onchainRes = await client.callTool({ name: 'get_onchain_status', arguments: {} });
    const onchain = parseToolJson(onchainRes, 'get_onchain_status');
    const oc = onchain.data;
    assert.equal(oc.ok, true, 'get_onchain_status ok !== true');
    assert.equal(oc.network, 'testnet', 'Expected network=testnet');
    assert.equal(oc.address, ov.you.address, 'Expected wallet address to match overview');
    assert.equal(typeof oc.funded, 'boolean', 'Expected boolean funded flag');
    assert.equal(typeof oc.xlmBalance, 'string', 'Expected string xlmBalance');
    assert.ok(Array.isArray(oc.onChainDeeds), 'Expected onChainDeeds array');
    assert.ok(Array.isArray(oc.recentOnChainTxs), 'Expected recentOnChainTxs array');
    assert.ok(typeof oc.explorerUrl === 'string' && oc.explorerUrl.includes(oc.address), 'Expected explorerUrl containing wallet address');

    console.log(
      `[PASS] get_onchain_status(): network=${oc.network} funded=${oc.funded} xlm=${oc.xlmBalance} gld=${oc.gldBalance ?? 'n/a'} deeds=${oc.onChainDeeds.length} txs=${oc.recentOnChainTxs.length} contracts=${oc.deployedContracts ? Object.keys(oc.deployedContracts).length : 0} (${onchain.byteSize} bytes)`,
    );
    console.log('[PASS] MCP stdio smoke test completed cleanly.');
  } finally {
    await client.close();
  }
}

main().catch((err) => {
  console.error('[FAIL] MCP smoke test failed:', err);
  process.exit(1);
});
