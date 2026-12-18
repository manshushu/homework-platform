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
const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-teacher-auth-'));
process.env.STORAGE_DIR = storageDir;

const db = require('../server/db');
const auth = require('../server/utils/auth');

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
      throw new Error(`server exited prematurely with code ${child.exitCode}`);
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
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(rootDir, 'server', 'index.js')], {
    cwd: rootDir,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), STORAGE_DIR: storageDir },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let logs = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      logs = (logs + chunk).slice(-3000);
    });
  }

  try {
    await waitForServer(baseUrl, child);

    const jsDir = path.join(rootDir, 'public', 'js');
    const teacherScripts = fs
      .readdirSync(jsDir)
      .filter((name) => /^teacher(?:-[a-z0-9-]+)?\.js$/i.test(name))
      .sort();

    assert(teacherScripts.includes('teacher.js'), 'teacher.js should exist');
    assert(teacherScripts.includes('teacher-assignments.js'), 'teacher-assignments.js should exist');

    // Unauthenticated access to any teacher*.js must return 401
    for (const file of teacherScripts) {
      const res = await fetch(`${baseUrl}/js/${file}`);
      const body = await res.text();
      assert.equal(res.status, 401, `${file} unauthenticated should return 401, got ${res.status}`);
      assert(body.includes('auth required'), `${file} should return auth required comment`);
    }

    // Student script must remain accessible without login
    const studentRes = await fetch(`${baseUrl}/js/app.js`);
    assert.equal(studentRes.status, 200, 'student app.js should remain accessible without login');

    // Login as teacher
    const loginRes = await fetch(`${baseUrl}/api/teacher/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password })
    });
    assert.equal(loginRes.status, 200, 'teacher login should succeed');
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0];
    assert(cookie, 'login should issue session cookie');

    // Authenticated access to every teacher*.js must return 200
    for (const file of teacherScripts) {
      const res = await fetch(`${baseUrl}/js/${file}`, { headers: { Cookie: cookie } });
      assert.equal(res.status, 200, `${file} authenticated should return 200, got ${res.status}`);
      assert.equal(res.headers.get('cache-control'), 'no-store', `${file} should set no-store`);
    }

    console.log(`PASS teacher script auth guard (${teacherScripts.length} scripts checked)`);
  } catch (err) {
    console.error('Server logs:\n' + logs);
    throw err;
  } finally {
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    db.db.close();
    fs.rmSync(storageDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 100 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
