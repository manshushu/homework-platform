'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const testsDir = path.join(rootDir, 'tests');

const files = fs
  .readdirSync(testsDir)
  .filter((name) => /^verify_.*\.js$/i.test(name))
  .sort();

let passed = 0;
let skipped = 0;
let failed = 0;

for (const file of files) {
  const fullPath = path.join(testsDir, file);
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, [fullPath], {
    cwd: rootDir,
    encoding: 'utf8',
    timeout: 120000
  });
  const elapsedMs = Date.now() - startedAt;
  const output = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  const lines = output ? output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];
  const lastLine = lines.at(-1) || '';
  const isSkip = result.status === 0 && lines.some((line) => /^SKIP\b/i.test(line));

  if (result.status !== 0) {
    failed += 1;
    console.log(`[FAIL] ${file} (${elapsedMs}ms) -> exit ${result.status}${lastLine ? ': ' + lastLine : ''}`);
    if (output) {
      console.log(output.split(/\r?\n/).slice(-12).join('\n'));
    }
  } else if (isSkip) {
    skipped += 1;
    console.log(`[SKIP] ${file} (${elapsedMs}ms) -> ${lastLine}`);
  } else {
    passed += 1;
    console.log(`[PASS] ${file} (${elapsedMs}ms)${lastLine ? ' -> ' + lastLine.slice(0, 120) : ''}`);
  }
}

console.log(`\nSummary: ${passed} passed, ${skipped} skipped, ${failed} failed (total ${files.length})`);

if (failed > 0) {
  process.exitCode = 1;
}
