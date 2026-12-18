'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const rootDir = path.resolve(__dirname, '..');
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-security-'));
process.env.STORAGE_DIR = storageDir;

const db = require('../server/db');
const auth = require('../server/utils/auth');
const antiCopy = require('../server/utils/antiCopy');

const password = crypto.randomBytes(16).toString('hex');
auth.updateTeacherPassword(password);

async function getFreePort() {
  const server = net.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForServer(baseUrl, child) {
  for (let i = 0; i < 80; i++) {
    if (child.exitCode !== null) {
      throw new Error(`server exited with code ${child.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/info`);
      if (res.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('server not ready');
}

async function main() {
  // 1. Unit checks for auth rate limit helper
  auth.resetLoginRateLimits();
  const testIp = '10.0.0.42';
  assert.equal(auth.checkLoginRateLimit(testIp).allowed, true);
  for (let i = 0; i < 4; i++) {
    const r = auth.recordLoginFailure(testIp);
    assert.equal(r.locked, false);
  }
  const fifth = auth.recordLoginFailure(testIp);
  assert.equal(fifth.locked, true);
  const blocked = auth.checkLoginRateLimit(testIp);
  assert.equal(blocked.allowed, false);
  assert(blocked.retryAfterSeconds > 0);
  auth.clearLoginFailures(testIp);
  assert.equal(auth.checkLoginRateLimit(testIp).allowed, true);

  // 2. Unit check for antiCopy materialHashCache via checkSubmissionAntiCopy
  const sampleFile = path.join(storageDir, 'sample.txt');
  fs.writeFileSync(sampleFile, 'hello-anti-copy-content-for-hash');
  const acRes = antiCopy.checkSubmissionAntiCopy({
    submission: {
      id: 1,
      student_no: 1,
      file_path: sampleFile,
      original_name: 'sample.txt',
      file_hash: antiCopy.computeFileSha256(sampleFile)
    },
    peers: [],
    materials: [{ id: 1, file_path: sampleFile, original_name: 'sample.txt' }]
  });
  assert.equal(acRes.plagiarismFlag, 'untouched_template');

  // 3. HTTP integration checks: login rate limit -> 429 & oversized JSON -> 413
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(rootDir, 'server', 'index.js')], {
    cwd: rootDir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), STORAGE_DIR: storageDir },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let logs = '';
  for (const s of [child.stdout, child.stderr]) {
    s.on('data', (d) => {
      logs = (logs + d).slice(-3000);
    });
  }

  try {
    await waitForServer(baseUrl, child);

    // Oversized JSON body (>10MB) should be rejected with 413
    const bigPayload = JSON.stringify({ pad: 'a'.repeat(11 * 1024 * 1024) });
    const bigRes = await fetch(`${baseUrl}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bigPayload
    });
    assert.equal(bigRes.status, 413, `oversized JSON should return 413, got ${bigRes.status}`);

    // 5 failed login attempts -> 401, 6th -> 429
    for (let i = 0; i < 5; i++) {
      const failRes = await fetch(`${baseUrl}/api/teacher/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'wrong-password' })
      });
      assert.equal(failRes.status, 401, `attempt ${i + 1} should return 401`);
    }

    const lockedRes = await fetch(`${baseUrl}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    assert.equal(lockedRes.status, 429, `6th attempt should return 429, got ${lockedRes.status}`);

    console.log('PASS security hardening (login rate limit 429, 10mb JSON cap 413, antiCopy cache)');
  } catch (err) {
    console.error('Server logs:\n' + logs);
    throw err;
  } finally {
    if (child.exitCode === null) {
      const done = once(child, 'exit');
      child.kill();
      await done;
    }
    db.db.close();
    fs.rmSync(storageDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
