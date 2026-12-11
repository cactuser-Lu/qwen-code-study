import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-05.test.mjs [reference|handlewriting]');
}
const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const { openTranscriptStore } = await import(new URL('storage/transcript-store.ts', source));
const sessionId = 'onboarding-review';
const title = '入职准备清单';
const followUp = '上次标题改成了什么';
const plainTurn = (text) => [
  { role: 'user', content: text },
  { role: 'assistant', content: text, toolCalls: [] },
];

async function logPath(t) {
  const dir = await mkdtemp(join(tmpdir(), 'qwen-study-05-'));
  const path = join(dir, 'conversation.jsonl');
  t.after(async () => {
    try {
      await unlink(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await rmdir(dir);
  });
  return path;
}

function runNode(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(result.error);
  return result;
}

function cli(path, prompt, args, id = sessionId) {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  return runNode([entry, '--prompt', prompt, '--session', id, '--transcript', path, ...args]);
}

function update(path, extra = []) {
  return cli(path, '修改入职笔记标题', ['--scenario', 'update-note', '--approval', 'approve', ...extra]);
}

async function records(path) {
  const text = await readFile(path, 'utf8');
  assert.ok(text.endsWith('\n'), 'A committed line ends in LF');
  return text.slice(0, -1).split('\n').map((line) => JSON.parse(line));
}

test(`${implementation} a new CLI process recalls the committed tool result and appends only the new turn`, async (t) => {
  const path = await logPath(t);
  const first = update(path);
  assert.equal(first.status, 0, first.stderr);
  const [turn] = await records(path);
  assert.deepEqual(turn, {
    type: 'turn_end', sessionId,
    messages: [
      { role: 'user', content: '修改入职笔记标题' },
      { role: 'assistant', content: '', toolCalls: [
        { callId: 'u1', name: 'update_note', arguments: { id: 'onboarding', title } },
      ] },
      { role: 'tool', result: { callId: 'u1', status: 'success', output: title } },
      { role: 'assistant', content: `已更新笔记标题：${title}`, toolCalls: [] },
    ],
  });
  const resumed = cli(path, followUp, ['--scenario', 'recall-note']);
  const reply = `会话记录中的新标题：${title}`;
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.stdout, `${reply}\n`);
  assert.deepEqual(await records(path), [turn, {
    type: 'turn_end', sessionId,
    messages: [{ role: 'user', content: followUp }, { role: 'assistant', content: reply, toolCalls: [] }],
  }]);
});

async function probeNewProcess(sourceUrl, path, id) {
  const module = (name) => import(new URL(name, sourceUrl));
  const [
    { openTranscriptStore }, { createSession }, { runAgentLoop },
    { createRecallNoteModel }, { createToolRegistry }, { createUpdateNoteTool },
  ] = await Promise.all([
    module('storage/transcript-store.ts'), module('core/session.ts'), module('core/agent-loop.ts'),
    module('model/recall-note-scenario.ts'), module('tools/tool-registry.ts'), module('tools/update-note.ts'),
  ]);
  const store = openTranscriptStore(new URL(path));
  let writes = 0;
  const workspace = {
    read() { return undefined; },
    updateTitle(_id, title) { writes++; return { title, body: '' }; },
  };
  const session = createSession(id, await store.load(id));
  const model = createRecallNoteModel();
  const events = await Array.fromAsync(runAgentLoop({
    prompt: '继续追问', model, session, notes: {}, signal: new AbortController().signal,
    registry: createToolRegistry([createUpdateNoteTool(workspace)]),
    approval: { async request() { return true; } },
  }));
  console.log(JSON.stringify({ writes, events, requests: model.requests }));
}

test(`${implementation} restores tool messages into a fresh model request without executing old tools`, async (t) => {
  const path = await logPath(t);
  const first = update(path);
  assert.equal(first.status, 0, first.stderr);
  const [history] = await records(path);
  const probe = runNode([
    '--input-type=module', '-e', `await (${probeNewProcess})(...process.argv.slice(1));`,
    source.href, pathToFileURL(path).href, sessionId,
  ]);
  assert.equal(probe.status, 0, probe.stderr);
  const { writes, events, requests } = JSON.parse(probe.stdout);
  assert.equal(writes, 0);
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].messages, [...history.messages, { role: 'user', content: '继续追问' }]);
  assert.deepEqual(events, [
    { type: 'text_delta', text: `会话记录中的新标题：${title}` },
    { type: 'turn_end', reason: 'completed' },
  ]);
});

test(`${implementation} ignores a truncated UTF-8 tail and can append after restart`, async (t) => {
  const path = await logPath(t);
  const first = update(path);
  assert.equal(first.status, 0, first.stderr);
  const committed = await readFile(path, 'utf8');
  const incomplete = Buffer.from('{"type":"turn_end","messages":[{"content":"截');
  await appendFile(path, incomplete.subarray(0, -1));

  const resumed = cli(path, followUp, ['--scenario', 'recall-note']);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(resumed.stdout, `会话记录中的新标题：${title}\n`);
  const next = await readFile(path, 'utf8');
  assert.ok(next.startsWith(committed));
  assert.equal(next.includes('截'), false);
  assert.equal((await records(path)).length, 2);
});

test(`${implementation} isolates interleaved sessions and skips even a valid row without its LF`, async (t) => {
  const path = await logPath(t);
  const store = openTranscriptStore(pathToFileURL(path));
  const alpha = plainTurn('甲的第一轮');
  const beta = plainTurn('乙的第一轮');
  const uncommitted = plainTurn('甲的未提交轮');
  const second = plainTurn('甲的第二轮');
  assert.deepEqual(await store.load('alpha'), []);
  await store.appendTurn('alpha', alpha);
  await store.appendTurn('beta', beta);
  await appendFile(path, JSON.stringify({ type: 'turn_end', sessionId: 'alpha', messages: uncommitted }));
  assert.deepEqual(await store.load('alpha'), alpha);
  await store.appendTurn('alpha', second);
  assert.deepEqual(await store.load('alpha'), [...alpha, ...second]);
  assert.deepEqual(await store.load('beta'), beta);
});

test(`${implementation} never commits a budget-exhausted turn`, async (t) => {
  const path = await logPath(t);
  const first = update(path);
  assert.equal(first.status, 0, first.stderr);
  const committed = await readFile(path, 'utf8');
  const exhausted = update(path, ['--max-model-rounds', '1']);
  assert.equal(exhausted.status, 1, exhausted.stderr);
  assert.match(exhausted.stderr, /模型轮次预算已耗尽/);
  assert.equal(await readFile(path, 'utf8'), committed);
});

test(`${implementation} rejects an orphan result and reports damaged committed lines`, async (t) => {
  const path = await logPath(t);
  const store = openTranscriptStore(pathToFileURL(path));
  await assert.rejects(store.appendTurn(sessionId, [
    { role: 'user', content: '读笔记' },
    { role: 'assistant', content: '', toolCalls: [{ callId: 'r1', name: 'read_note', arguments: {} }] },
    { role: 'tool', result: { callId: 'other', status: 'success', output: '错误配对' } },
    { role: 'assistant', content: '答复', toolCalls: [] },
  ]), /已完成/);
  await assert.rejects(readFile(path), { code: 'ENOENT' });
  await writeFile(path, '{}\n');
  await assert.rejects(store.load(sessionId), /第 1 行/);
});
