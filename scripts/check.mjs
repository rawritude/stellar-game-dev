#!/usr/bin/env node
/**
 * HEX & DAGGER — Unified Quality Gate (`scripts/check.mjs`)
 *
 * Runs sequentially with per-step timing and a pass/fail summary:
 *   1. Secret scan (`S[A-Z2-7]{55}` across tracked source directories)
 *   2. TypeScript typechecks (`node`, `agent-sdk`, `mcp-server`)
 *   3. Production `@hex-and-dagger/web` build (`tsc --noEmit && vite build`)
 *   4. Fast unit suites (`pnpm test:unit` + `pnpm test:juice`)
 *   5. ZK keys and proofs (`pnpm test:circuits`)
 *   6. Rust Soroban workspace tests (`cargo test --workspace --quiet`)
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SECRET_RE = /\bS[A-Z2-7]{55}\b/g;
const TRACKED_PREFIXES = ['apps/', 'packages/', 'contracts/', 'scripts/', 'deployments/', 'docs/'];
const SKIP_EXTENSIONS = new Set([
  '.wasm',
  '.zkey',
  '.ptau',
  '.r1cs',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.ttf',
  '.woff',
  '.woff2',
  '.zip',
  '.gz',
]);
const SKIP_SEGMENTS = ['/node_modules/', '/dist/', '/target/', '/build/', '/data/', '/.git/'];
const MAX_SCAN_BYTES = 2 * 1024 * 1024;

function formatDuration(ms) {
  if (ms < 1000) return `${ms.toFixed(0)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function runSecretScan() {
  const raw = execFileSync('git', ['ls-files', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const trackedFiles = raw.split('\0').filter(Boolean);
  const hits = [];
  let scannedCount = 0;

  for (const rel of trackedFiles) {
    if (!TRACKED_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
    const normalized = `/${rel}`;
    if (SKIP_SEGMENTS.some((seg) => normalized.includes(seg))) continue;
    const ext = path.extname(rel).toLowerCase();
    if (SKIP_EXTENSIONS.has(ext)) continue;

    const abs = path.join(ROOT, rel);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SCAN_BYTES) continue;

    let content;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }
    scannedCount += 1;

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      SECRET_RE.lastIndex = 0;
      let match;
      while ((match = SECRET_RE.exec(lines[i])) !== null) {
        const val = match[0];
        hits.push(`${rel}:${i + 1} (${val.slice(0, 4)}...${val.slice(-4)})`);
      }
    }
  }

  if (hits.length > 0) {
    console.error(`  Found ${hits.length} potential Stellar secret key(s):`);
    for (const hit of hits) {
      console.error(`    - ${hit}`);
    }
    return { ok: false, detail: `${hits.length} leak(s) across ${scannedCount} files` };
  }
  console.log(`  Scanned ${scannedCount} tracked source files — 0 secrets found.`);
  return { ok: true, detail: `${scannedCount} files clean` };
}

function runCommand(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) {
    return { ok: false, detail: result.error.message };
  }
  return {
    ok: result.status === 0,
    detail: result.status === 0 ? 'exit 0' : `exit ${result.status ?? 'signal'}`,
  };
}

const STEPS = [
  {
    name: '1. Secret scan (S[A-Z2-7]{55})',
    run: () => runSecretScan(),
  },
  {
    name: '2a. Typecheck @hex-and-dagger/node',
    run: () => runCommand('pnpm', ['--filter', '@hex-and-dagger/node', 'typecheck']),
  },
  {
    name: '2b. Typecheck @hex-and-dagger/agent-sdk',
    run: () => runCommand('pnpm', ['--filter', '@hex-and-dagger/agent-sdk', 'typecheck']),
  },
  {
    name: '2c. Typecheck @hex-and-dagger/mcp-server',
    run: () => runCommand('pnpm', ['--filter', '@hex-and-dagger/mcp-server', 'typecheck']),
  },
  {
    name: '3. Build @hex-and-dagger/web',
    run: () => runCommand('pnpm', ['--filter', '@hex-and-dagger/web', 'build']),
  },
  {
    name: '4a. Unit tests (pnpm test:unit)',
    run: () => runCommand('pnpm', ['test:unit']),
  },
  {
    name: '4b. Juice tests (pnpm test:juice)',
    run: () => runCommand('pnpm', ['test:juice']),
  },
  {
    name: '5. ZK keys and proofs (pnpm test:circuits)',
    run: () => runCommand('pnpm', ['test:circuits']),
  },
  {
    name: '6. Soroban tests (cargo test --workspace --quiet)',
    run: () => runCommand('cargo', ['test', '--workspace', '--quiet']),
  },
];

const results = [];
const suiteStart = performance.now();

console.log('=== HEX & DAGGER Unified Quality Gate ===\n');

for (const step of STEPS) {
  console.log(`> ${step.name}`);
  const t0 = performance.now();
  const outcome = step.run();
  const elapsedMs = performance.now() - t0;
  results.push({
    name: step.name,
    ok: outcome.ok,
    detail: outcome.detail,
    elapsedMs,
  });
  console.log(
    `  [${outcome.ok ? 'PASS' : 'FAIL'}] ${step.name} (${formatDuration(elapsedMs)} — ${outcome.detail})\n`,
  );
}

const totalMs = performance.now() - suiteStart;
const failed = results.filter((r) => !r.ok);

console.log('=== Summary ===');
for (const r of results) {
  const badge = r.ok ? 'PASS' : 'FAIL';
  console.log(`  [${badge}] ${r.name.padEnd(50)} ${formatDuration(r.elapsedMs).padStart(8)}  (${r.detail})`);
}
console.log(
  `\nTotal: ${results.length - failed.length}/${results.length} passed in ${formatDuration(totalMs)}`,
);

if (failed.length > 0) {
  process.exit(1);
}
