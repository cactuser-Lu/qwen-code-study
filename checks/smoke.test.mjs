import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

function runCli(implementation, ...args) {
  const entry = fileURLToPath(
    new URL(`../${implementation}/src/cli/main.ts`, import.meta.url),
  );
  const result = spawnSync(process.execPath, [entry, ...args], {
    cwd: projectRoot,
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.ifError(result.error);
  return result;
}

for (const implementation of ['reference', 'handlewriting']) {
  test(`${implementation} displays help through its own CLI entry`, () => {
    const { status, stdout, stderr } = runCli(implementation, '--help');
    assert.equal(status, 0, stderr);
    assert.ok(stdout.includes(implementation), stdout);
    assert.match(stdout, /--prompt\b/);
  });

  test(`${implementation} rejects a prompt flag with no value`, () => {
    const { status, stderr } = runCli(implementation, '--prompt');
    assert.ok(Number.isInteger(status) && status > 0, stderr);
    assert.match(stderr, /--prompt\b/);
    assert.doesNotMatch(stderr, /TODO\(01\)/);
  });
}

test('handlewriting chapter-01-starter reaches the initial TODO', () => {
  const { status, stderr } = runCli('handlewriting', '--prompt', '请概括入职笔记');
  assert.ok(Number.isInteger(status) && status > 0, stderr);
  assert.ok(stderr.includes('handlewriting'), stderr);
  assert.match(stderr, /TODO\(01\)/);
});
