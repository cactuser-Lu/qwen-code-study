import assert from 'node:assert/strict';
import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { events, json, scratch, session, source, web } from './web-advanced-fixture.mjs';

async function fixture(t) {
  const area = await scratch(t);
  t.after(area.clean);
  const directory = join(area.root, 'workspace');
  await mkdir(directory);
  await writeFile(join(directory, 'note.md'), 'visible document', 'utf8');
  await writeFile(join(area.root, 'outside.md'), 'outside document', 'utf8');
  return { directory, outside: join(area.root, 'outside.md') };
}

async function pause(url, prompt, signal) {
  const reader = events(await json(url + '/turns', 'POST', { prompt }, signal));
  const call = (await reader.next()).value;
  const gate = (await reader.next()).value;
  assert.equal(call.type, 'tool_requested');
  assert.equal(gate.type, 'approval_requested');
  assert.equal(gate.request.call.callId, call.call.callId);
  return { reader, call: call.call, token: gate.request.token };
}

test('waits for a matching one-time approval, runs PowerShell, and returns the same call ID', { timeout: 12_000 }, async (t) => {
  const { directory } = await fixture(t);
  const origin = await web(t, { workspaceDirectory: directory });
  const url = await session(origin);
  const another = await session(origin);
  const gate = await pause(url, '列出工作区文件');
  const next = gate.reader.next();
  assert.equal(await Promise.race([next.then(() => 'early'), setTimeout(60, 'waiting')]), 'waiting');
  assert.equal((await json(another + '/approval', 'POST', { token: gate.token, approved: true })).status, 409);
  assert.equal((await json(url + '/approval', 'POST', { token: gate.token, approved: true })).status, 204);
  assert.equal((await json(url + '/approval', 'POST', { token: gate.token, approved: true })).status, 409);
  const result = (await next).value.result;
  assert.deepEqual(result, { callId: gate.call.callId, status: 'success', output: 'note.md' });
  const remainder = await Array.fromAsync(gate.reader);
  assert.equal(remainder.at(-1).reason, 'completed');
  const saved = await (await fetch(url)).json();
  assert.deepEqual(saved.messages.find(({ role }) => role === 'tool').result, result);
});

test('rejects or cancels without file results, and permits approved reads', { timeout: 12_000 }, async (t) => {
  const { directory } = await fixture(t);
  const origin = await web(t, { workspaceDirectory: directory });
  const url = await session(origin);
  const rejected = await pause(url, '读取文件 note.md');
  assert.equal((await json(url + '/approval', 'POST', { token: rejected.token, approved: false })).status, 204);
  const denied = await Array.fromAsync(rejected.reader);
  assert.equal(denied[0].result.status, 'rejected');
  assert.doesNotMatch(JSON.stringify(denied), /visible document/);
  const controller = new AbortController();
  const cancelled = await pause(url, '读取文件 note.md', controller.signal);
  controller.abort();
  await cancelled.reader.return();
  for (let attempt = 0; attempt < 25; attempt++) {
    const retry = await json(url, 'PATCH', { title: 'released' });
    if (retry.ok) break;
    assert.equal(retry.status, 409);
    await setTimeout(10);
  }
  assert.equal((await json(url + '/approval', 'POST', { token: cancelled.token, approved: true })).status, 409);
  const history = await (await fetch(url)).json();
  assert.equal(history.messages.filter(({ role }) => role === 'user').length, 1);
  const allowed = await pause(url, '读取文件 note.md');
  assert.equal((await json(url + '/approval', 'POST', { token: allowed.token, approved: true })).status, 204);
  const results = await Array.fromAsync(allowed.reader);
  assert.deepEqual(results[0].result, { callId: allowed.call.callId, status: 'success', output: 'visible document' });
});

test('rejects arbitrary PowerShell, path traversal and linked directory escape', async (t) => {
  const { directory } = await fixture(t);
  const { createLocalTools } = await import(new URL('tools/local-workspace.ts', source));
  const [read, command] = createLocalTools(directory);
  assert.throws(() => command.validate({ command: 'Get-Date; Write-Output unsafe' }), /请选择/);
  assert.throws(() => read.validate({ path: '..\\outside.md' }), /相对路径/);
  assert.throws(() => read.validate({ path: 'C:\\outside.md' }), /相对路径/);
  const otherDirectory = join(directory, '..', 'outside');
  await mkdir(otherDirectory);
  await writeFile(join(otherDirectory, 'note.md'), 'outside document', 'utf8');
  await symlink(otherDirectory, join(directory, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(() => read.execute({ path: 'linked/note.md' }, new AbortController().signal), /工作区内/);
});
