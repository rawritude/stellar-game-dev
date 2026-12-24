/* eslint-disable no-restricted-globals */
// Dedicated Off-Main-Thread BN254 Groth16 Proving Web Worker
// Keeps 60fps canvas animation completely smooth during ZK witness generation & proving.

importScripts('/snarkjs.min.js');

/** @type {Map<string, ArrayBuffer>} */
const artifactCache = new Map();
/** @type {Map<string, Promise<ArrayBuffer>>} */
const inflightFetches = new Map();

function isValidWasmHeader(bytes) {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x61 &&
    bytes[2] === 0x73 &&
    bytes[3] === 0x6d
  );
}

async function fetchArtifactBuffer(filename) {
  const cached = artifactCache.get(filename);
  if (cached) return cached;

  const existing = inflightFetches.get(filename);
  if (existing) return existing;

  const promise = (async () => {
    const res = await fetch(`/circuits/${filename}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch circuit artifact ${filename} (${res.status})`);
    }
    const buf = await res.arrayBuffer();
    const view = new Uint8Array(buf);
    if (view.length <= 1024 || (filename.endsWith('.wasm') && !isValidWasmHeader(view))) {
      throw new Error(`Invalid circuit artifact received for ${filename}`);
    }
    artifactCache.set(filename, buf);
    return buf;
  })();

  inflightFetches.set(filename, promise);
  try {
    return await promise;
  } finally {
    inflightFetches.delete(filename);
  }
}

async function loadCircuitPairBuffers(circuit, providedWasm, providedZkey) {
  const wasmName = `${circuit}.wasm`;
  const zkeyName = `${circuit}_final.zkey`;

  if (providedWasm instanceof ArrayBuffer && providedWasm.byteLength > 1024) {
    artifactCache.set(wasmName, providedWasm);
  }
  if (providedZkey instanceof ArrayBuffer && providedZkey.byteLength > 1024) {
    artifactCache.set(zkeyName, providedZkey);
  }

  const [wasmBuf, zkeyBuf] = await Promise.all([
    fetchArtifactBuffer(wasmName),
    fetchArtifactBuffer(zkeyName),
  ]);
  return { wasmBuf, zkeyBuf };
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'prewarm') {
    const circuits = Array.isArray(msg.circuits) ? msg.circuits : [];
    const results = [];
    for (const circuit of circuits) {
      if (typeof circuit !== 'string') continue;
      try {
        await loadCircuitPairBuffers(circuit);
        results.push({ circuit, ok: true });
      } catch (err) {
        results.push({
          circuit,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (typeof msg.id === 'number') {
      self.postMessage({ type: 'prewarm-result', id: msg.id, results });
    }
    return;
  }

  if (msg.type === 'prove') {
    const { id, circuit, input, wasm, zkey } = msg;
    try {
      if (!self.snarkjs || !self.snarkjs.groth16) {
        throw new Error('snarkjs runtime not initialized in ZK worker');
      }
      const { wasmBuf, zkeyBuf } = await loadCircuitPairBuffers(circuit, wasm, zkey);
      const t0 = performance.now();
      const { proof, publicSignals } = await self.snarkjs.groth16.fullProve(
        input,
        new Uint8Array(wasmBuf),
        new Uint8Array(zkeyBuf),
      );
      const provingMs = Math.max(1, Math.round(performance.now() - t0));
      self.postMessage({
        type: 'prove-result',
        id,
        ok: true,
        proof,
        publicSignals,
        provingMs,
      });
    } catch (err) {
      self.postMessage({
        type: 'prove-result',
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
};
