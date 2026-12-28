#!/usr/bin/env node
/**
 * Build pipeline for HEX & DAGGER BN254 Groth16 + Poseidon circuits:
 *   1. Compiles all 3 Circom circuits (--r1cs --wasm --sym)
 *   2. Generates a local Powers of Tau (pot12, 2^12 = 4096 constraints)
 *   3. Runs Groth16 setup + secret contribution + beacon, verifies that chain, exports verification keys
 *   4. Copies browser artifacts (.wasm, _final.zkey, _vk.json) into apps/web/public/circuits/
 *
 * Every run produces NEW verification keys. Contracts that hold the previous ones reject the new
 * proofs until `zk-veil` is given the new keys (`scripts/upload-vkeys.mjs`). Run
 * `scripts/generate-soroban-zk-fixture.mjs` afterwards so the contract tests use the new keys too.
 */

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CIRCUITS_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(CIRCUITS_DIR, "..");
const SRC_DIR = path.join(CIRCUITS_DIR, "src");
const BUILD_DIR = path.join(CIRCUITS_DIR, "build");
const PTAU_DIR = path.join(BUILD_DIR, "ptau");
const ZKEY_DIR = path.join(BUILD_DIR, "zkeys");
const VKEY_DIR = path.join(BUILD_DIR, "vkeys");
const WEB_PUBLIC_CIRCUITS_DIR = path.join(REPO_ROOT, "apps", "web", "public", "circuits");

const CIRCUITS = ["garrison_commit", "scout_response", "stealth_march"];

const PTAU_POWER = 12; // 2^12 = 4096 constraints (plenty for ~500-1500 constraint circuits)
const PTAU_0 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0000.ptau`);
const PTAU_1 = path.join(PTAU_DIR, `pot${PTAU_POWER}_0001.ptau`);
const PTAU_FINAL = path.join(PTAU_DIR, `pot${PTAU_POWER}_final.ptau`);

// Ensure ~/.local/bin is in PATH so `circom` is found reliably
const LOCAL_BIN = path.join(os.homedir(), ".local", "bin");
const ENV = {
  ...process.env,
  PATH: `${LOCAL_BIN}:${process.env.PATH ?? ""}`,
};

const SNARKJS_BIN = path.join(CIRCUITS_DIR, "node_modules", ".bin", "snarkjs");

const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const ONLY_CIRCUIT = onlyArg ? onlyArg.slice("--only=".length).trim() : null;
if (ONLY_CIRCUIT && !CIRCUITS.includes(ONLY_CIRCUIT)) {
  console.error(`Unknown circuit "${ONLY_CIRCUIT}". Expected one of: ${CIRCUITS.join(", ")}`);
  process.exit(1);
}
const TARGET_CIRCUITS = ONLY_CIRCUIT ? [ONLY_CIRCUIT] : CIRCUITS;

function run(cmd, args, label) {
  const start = performance.now();
  const output = execFileSync(cmd, args, {
    cwd: CIRCUITS_DIR,
    env: ENV,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const elapsedMs = Math.round(performance.now() - start);
  if (label) {
    console.log(`  [ok] ${label} (${elapsedMs}ms)`);
  }
  return output;
}

function parseR1csInfo(infoText) {
  const match = (re) => {
    const m = infoText.match(re);
    return m ? Number(m[1]) : null;
  };
  return {
    wires: match(/# of Wires:\s*(\d+)/i),
    constraints: match(/# of Constraints:\s*(\d+)/i),
    privateInputs: match(/# of Private Inputs:\s*(\d+)/i),
    publicInputs: match(/# of Public Inputs:\s*(\d+)/i),
    outputs: match(/# of Outputs:\s*(\d+)/i),
    labels: match(/# of Labels:\s*(\d+)/i),
  };
}

function ensureDirs() {
  for (const dir of [BUILD_DIR, PTAU_DIR, ZKEY_DIR, VKEY_DIR, WEB_PUBLIC_CIRCUITS_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function hasCircom() {
  try {
    execFileSync("circom", ["--version"], { env: ENV, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function compileCircuits(circuits = TARGET_CIRCUITS) {
  console.log(`\n=== 1. Compiling Circom circuits (BN254): ${circuits.join(", ")} ===`);
  const stats = {};

  if (!hasCircom()) {
    console.log("  [skip] circom not installed: using the committed .r1cs/.wasm (edits to src/*.circom are ignored)");
    const known = JSON.parse(fs.readFileSync(path.join(BUILD_DIR, "manifest.json"), "utf8")).circuits;
    for (const name of circuits) stats[name] = known[name];
    return stats;
  }

  for (const name of circuits) {
    const srcFile = path.join(SRC_DIR, `${name}.circom`);
    const circomOut = run(
      "circom",
      [srcFile, "--r1cs", "--wasm", "--sym", "-o", BUILD_DIR, "-l", path.join(CIRCUITS_DIR, "node_modules")],
      `circom ${name}.circom`,
    );

    const r1csPath = path.join(BUILD_DIR, `${name}.r1cs`);
    const infoOut = run(SNARKJS_BIN, ["r1cs", "info", r1csPath]);
    const parsed = parseR1csInfo(infoOut);

    const nlMatch = circomOut.match(/non-linear constraints:\s*(\d+)/i);
    const lMatch = circomOut.match(/(?<!non-)linear constraints:\s*(\d+)/i);

    stats[name] = {
      ...parsed,
      nonLinearConstraints: nlMatch ? Number(nlMatch[1]) : parsed.constraints,
      linearConstraints: lMatch ? Number(lMatch[1]) : 0,
    };

    console.log(
      `       constraints=${stats[name].constraints} (non-linear=${stats[name].nonLinearConstraints}, linear=${stats[name].linearConstraints}), ` +
        `pubIn=${stats[name].publicInputs}, privIn=${stats[name].privateInputs}, out=${stats[name].outputs}`,
    );
  }

  return stats;
}

function generatePowersOfTau() {
  console.log(`\n=== 2. Generating local Powers of Tau (pot${PTAU_POWER}, 2^${PTAU_POWER} = ${2 ** PTAU_POWER} max constraints) ===`);

  if (fs.existsSync(PTAU_FINAL) && !process.argv.includes("--force-ptau")) {
    console.log(`  [skip] Reusing existing ${path.relative(CIRCUITS_DIR, PTAU_FINAL)} (pass --force-ptau to regenerate)`);
    return;
  }

  run(SNARKJS_BIN, ["powersoftau", "new", "bn128", String(PTAU_POWER), PTAU_0], "powersoftau new bn128 12");
  run(
    SNARKJS_BIN,
    [
      "powersoftau",
      "contribute",
      PTAU_0,
      PTAU_1,
      "--name=HEX & DAGGER Local Phase 1",
      `-e=${randomBytes(64).toString("hex")}`,
    ],
    "powersoftau contribute",
  );
  run(SNARKJS_BIN, ["powersoftau", "prepare", "phase2", PTAU_1, PTAU_FINAL], "powersoftau prepare phase2");
}

function setupGroth16(circuits = TARGET_CIRCUITS) {
  console.log(`\n=== 3. Running Groth16 setup + beacon + vkey export: ${circuits.join(", ")} ===`);

  for (const name of circuits) {
    const r1csPath = path.join(BUILD_DIR, `${name}.r1cs`);
    const zkey0 = path.join(ZKEY_DIR, `${name}_0000.zkey`);
    const zkey1 = path.join(ZKEY_DIR, `${name}_0001.zkey`);
    const zkeyFinal = path.join(ZKEY_DIR, `${name}_final.zkey`);
    const vkeyPath = path.join(VKEY_DIR, `${name}_vk.json`);

    run(SNARKJS_BIN, ["groth16", "setup", r1csPath, PTAU_FINAL, zkey0], `groth16 setup ${name}`);
    // The beacon below is public, so on its own it would leave the trapdoor public and let anyone
    // forge proofs. This contribution is what makes the keys sound: its randomness is never stored.
    run(
      SNARKJS_BIN,
      ["zkey", "contribute", zkey0, zkey1, `--name=HEX & DAGGER ${name} Phase 2`, `-e=${randomBytes(64).toString("hex")}`],
      `zkey contribute ${name}`,
    );
    run(
      SNARKJS_BIN,
      [
        "zkey",
        "beacon",
        zkey1,
        zkeyFinal,
        "0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
        "10",
        `-n=HEX & DAGGER ${name} Final Beacon`,
      ],
      `zkey beacon ${name}`,
    );
    run(SNARKJS_BIN, ["zkey", "verify", r1csPath, PTAU_FINAL, zkeyFinal], `zkey verify ${name}`);
    run(SNARKJS_BIN, ["zkey", "export", "verificationkey", zkeyFinal, vkeyPath], `export vkey ${name}`);
    fs.rmSync(zkey0, { force: true });
    fs.rmSync(zkey1, { force: true });
  }
}

function copyBrowserArtifacts(stats, circuits = TARGET_CIRCUITS) {
  console.log(`\n=== 4. Copying browser artifacts to ${path.relative(REPO_ROOT, WEB_PUBLIC_CIRCUITS_DIR)} ===`);

  for (const name of circuits) {
    const wasmSrc = path.join(BUILD_DIR, `${name}_js`, `${name}.wasm`);
    const zkeySrc = path.join(ZKEY_DIR, `${name}_final.zkey`);
    const vkeySrc = path.join(VKEY_DIR, `${name}_vk.json`);

    const wasmDst = path.join(WEB_PUBLIC_CIRCUITS_DIR, `${name}.wasm`);
    const zkeyDst = path.join(WEB_PUBLIC_CIRCUITS_DIR, `${name}_final.zkey`);
    const vkeyDst = path.join(WEB_PUBLIC_CIRCUITS_DIR, `${name}_vk.json`);

    fs.copyFileSync(wasmSrc, wasmDst);
    fs.copyFileSync(zkeySrc, zkeyDst);
    fs.copyFileSync(vkeySrc, vkeyDst);

    const wasmKb = (fs.statSync(wasmDst).size / 1024).toFixed(1);
    const zkeyKb = (fs.statSync(zkeyDst).size / 1024).toFixed(1);
    const vkeyKb = (fs.statSync(vkeyDst).size / 1024).toFixed(1);

    console.log(`  [ok] ${name}: wasm=${wasmKb}KB, zkey=${zkeyKb}KB, vk=${vkeyKb}KB`);
  }

  const manifestPath = path.join(BUILD_DIR, "manifest.json");
  let existingCircuits = {};
  if (ONLY_CIRCUIT && fs.existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (existing && typeof existing.circuits === "object" && existing.circuits !== null) {
        existingCircuits = existing.circuits;
      }
    } catch {
      existingCircuits = {};
    }
  }

  const manifest = {
    protocol: "groth16",
    curve: "bn128",
    ptauPower: PTAU_POWER,
    builtAt: new Date().toISOString(),
    circuits: {
      ...existingCircuits,
      ...stats,
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
}

function main() {
  const totalStart = performance.now();
  ensureDirs();
  if (ONLY_CIRCUIT) {
    console.log(`Building single circuit: ${ONLY_CIRCUIT} (--only mode; preserving other circuits)`);
  }
  const stats = compileCircuits(TARGET_CIRCUITS);
  generatePowersOfTau();
  setupGroth16(TARGET_CIRCUITS);
  copyBrowserArtifacts(stats, TARGET_CIRCUITS);
  const totalSec = ((performance.now() - totalStart) / 1000).toFixed(2);
  console.log(`\nBuild complete in ${totalSec}s.`);
}

main();
