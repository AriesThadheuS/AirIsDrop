'use strict';

/**
 * AirIsDrop — Staging Persistence & kill -9 Crash Recovery Test
 * Verifies:
 *   1. stagingAdapter initializes with persistent GCS object storage (durable: true, backend: 'gcs').
 *   2. A staged blob written by Pod A survives an abrupt SIGKILL (kill -9) of Pod A.
 *   3. A brand-new Pod B process with empty RAM retrieves the exact staged payload with zero data loss.
 */

const assert = require('assert');
const crypto = require('crypto');
const http = require('http');
const { CRC32C } = require('../../server/node_modules/@google-cloud/storage/build/cjs/src/crc32c.js');

function computeGcsHashes(buf) {
  const crc = new CRC32C();
  crc.update(buf);
  return {
    crc32c: crc.toString(),
    md5Hash: crypto.createHash('md5').update(buf).digest('base64'),
  };
}
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function startDiskBackedGcsEmulator(storeDir) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      const pathname = url.pathname;

      // GCS JSON API resumable upload init: POST /upload/storage/v1/b/:bucket/o?uploadType=resumable
      if (req.method === 'POST' && pathname.startsWith('/upload/storage/v1/b/') && url.searchParams.get('uploadType') === 'resumable') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          let objName = url.searchParams.get('name') || 'unknown';
          try {
            const meta = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if (meta.name) objName = meta.name;
          } catch (_) {}
          const host = req.headers.host || '127.0.0.1';
          const uploadUrl = `http://${host}/upload/resumable/${encodeURIComponent(objName)}`;
          res.writeHead(200, { Location: uploadUrl, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({}));
        });
        return;
      }

      // GCS resumable upload chunk PUT
      if (req.method === 'PUT' && pathname.startsWith('/upload/resumable/')) {
        const objName = decodeURIComponent(pathname.slice('/upload/resumable/'.length));
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks);
          const safeFile = path.join(storeDir, Buffer.from(objName).toString('hex'));
          fs.writeFileSync(safeFile, body);
          const hashes = computeGcsHashes(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ kind: 'storage#object', name: objName, size: String(body.length), ...hashes }));
        });
        return;
      }

      // GCS JSON API upload: POST /upload/storage/v1/b/:bucket/o
      if (req.method === 'POST' && pathname.startsWith('/upload/storage/v1/b/')) {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const raw = Buffer.concat(chunks);
          const name = url.searchParams.get('name') || 'unknown';
          // Handle simple or multipart upload body
          let body = raw;
          const ct = String(req.headers['content-type'] || '');
          let objName = name;
          if (ct.includes('multipart/related') || ct.includes('boundary=')) {
            const m = ct.match(/boundary=([^\s;]+)/);
            if (m) {
              const boundary = Buffer.from(`--${m[1]}`);
              const parts = [];
              let idx = raw.indexOf(boundary);
              while (idx !== -1) {
                const next = raw.indexOf(boundary, idx + boundary.length);
                if (next === -1) break;
                const slice = raw.subarray(idx + boundary.length + 2, next - 2);
                const hdrEnd = slice.indexOf('\r\n\r\n');
                if (hdrEnd !== -1) parts.push(slice.subarray(hdrEnd + 4));
                idx = next;
              }
              if (parts.length >= 1) {
                try {
                  const meta = JSON.parse(parts[0].toString('utf8'));
                  if (meta.name) objName = meta.name;
                } catch (_) {}
              }
              if (parts.length >= 2) {
                body = parts[1];
              }
            }
          }
          const safeFile = path.join(storeDir, Buffer.from(objName).toString('hex'));
          fs.writeFileSync(safeFile, body);
          const hashes = computeGcsHashes(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ kind: 'storage#object', name: objName, size: String(body.length), ...hashes }));
        });
        return;
      }

      // GCS JSON API metadata/download: GET [/download][/storage/v1]/b/:bucket/o/:object
      const objMatch = pathname.match(/^(?:\/download)?(?:\/storage\/v1)?\/b\/[^/]+\/o\/(.+)$/);
      if (objMatch) {
        const objName = decodeURIComponent(objMatch[1]);
        const safeFile = path.join(storeDir, Buffer.from(objName).toString('hex'));
        if (req.method === 'GET') {
          if (!fs.existsSync(safeFile)) {
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 404, message: 'No such object' } }));
            return;
          }
          const data = fs.readFileSync(safeFile);
          const hashes = computeGcsHashes(data);
          if (url.searchParams.get('alt') === 'media') {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(data.length) });
            res.end(data);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ kind: 'storage#object', name: objName, size: String(data.length), ...hashes }));
          return;
        }
        if (req.method === 'DELETE') {
          if (fs.existsSync(safeFile)) fs.unlinkSync(safeFile);
          res.writeHead(204);
          res.end();
          return;
        }
      }

      console.error('[GCS-Emulator] UNMATCHED:', req.method, req.url);
      res.writeHead(404);
      res.end();
    });

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, endpoint: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function run() {
  const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'airisdrop-gcs-sim-'));
  const { server, endpoint } = await startDiskBackedGcsEmulator(storeDir);
  const sessionId = `sess-kill9-${Date.now()}`;
  const expectedPayload = Buffer.from(`AIRISDROP_DURABLE_PAYLOAD_${Date.now()}_ZERO_LOSS`);
  const adapterPath = path.resolve(__dirname, '../storage/stagingAdapter.js').replace(/\\/g, '/');

  try {
    // Pod A: initialize GCS stagingAdapter, write blob, then stay alive so we can SIGKILL (kill -9) it
    const podA = spawn(
      process.execPath,
      [
        '-e',
        `
        const adapter = require(${JSON.stringify(adapterPath)});
        (async () => {
          const st = adapter.getStagingStatus();
          if (!st.durable || st.backend !== 'gcs') {
            console.error('NOT_DURABLE', st);
            process.exit(2);
          }
          await adapter.put(${JSON.stringify(sessionId)}, Buffer.from(${JSON.stringify(expectedPayload.toString('base64'))}, 'base64'));
          console.log('POD_A_WRITTEN:' + st.status);
          setInterval(() => {}, 1000);
        })().catch((e) => { console.error(e); process.exit(1); });
        `,
      ],
      {
        env: {
          ...process.env,
          STAGING_GCS_BUCKET: 'airisdrop-staging-test',
          STORAGE_EMULATOR_HOST: endpoint,
          NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    await new Promise((resolve, reject) => {
      let out = '';
      let err = '';
      const timer = setTimeout(() => reject(new Error(`Pod A timeout: ${out} ${err}`)), 10000);
      podA.stdout.on('data', (d) => {
        out += d.toString();
        if (out.includes('POD_A_WRITTEN:DURABLE_GCS')) {
          clearTimeout(timer);
          resolve();
        }
      });
      podA.stderr.on('data', (d) => { err += d.toString(); });
      podA.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Pod A exited early (${code}): ${err}`));
      });
    });

    // Simulate abrupt pod crash: kill -9 (SIGKILL)
    const killPromise = new Promise((resolve) => podA.on('exit', (code, signal) => resolve({ code, signal })));
    podA.kill('SIGKILL');
    const killRes = await killPromise;
    console.log(`  ✅  Pod A terminated via kill -9 simulation (signal=${killRes.signal || killRes.code})`);

    // Pod B: brand-new process with empty RAM reads the staged blob from persistent object storage
    const podBOut = await new Promise((resolve, reject) => {
      const podB = spawn(
        process.execPath,
        [
          '-e',
          `
          const adapter = require(${JSON.stringify(adapterPath)});
          (async () => {
            const st = adapter.getStagingStatus();
            const buf = await adapter.get(${JSON.stringify(sessionId)});
            if (!buf) { console.error('BLOB_MISSING'); process.exit(3); }
            console.log('POD_B_RECOVERED:' + st.backend + ':' + buf.toString('base64'));
          })().catch((e) => { console.error(e); process.exit(1); });
          `,
        ],
        {
          env: {
            ...process.env,
            STAGING_GCS_BUCKET: 'airisdrop-staging-test',
            STORAGE_EMULATOR_HOST: endpoint,
            NODE_ENV: 'test',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      let out = '';
      let err = '';
      podB.stdout.on('data', (d) => { out += d.toString(); });
      podB.stderr.on('data', (d) => { err += d.toString(); });
      podB.on('exit', (code) => {
        if (code !== 0) return reject(new Error(`Pod B failed (${code}): ${err} ${out}`));
        resolve(out);
      });
    });

    const match = podBOut.match(/POD_B_RECOVERED:gcs:([A-Za-z0-9+/=]+)/);
    assert.ok(match, `Expected Pod B recovery output, got: ${podBOut}`);
    const recovered = Buffer.from(match[1], 'base64');
    assert.strictEqual(recovered.equals(expectedPayload), true, 'Recovered payload must match byte-for-byte after kill -9');
    console.log('  ✅  Pod B recovered staged blob byte-for-byte after kill -9 (0 data loss, durable GCS)');
    console.log('\nstaging_persistence.test.cjs: 2 passed, 0 failed\n');
  } finally {
    server.close();
    fs.rmSync(storeDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
