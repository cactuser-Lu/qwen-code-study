import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法: node checks/chapter-01.test.mjs [reference|handlewriting]');
}

const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [{ runAgentLoop }, { createSession }, { ScriptedModel }] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('core/session.ts', source)),
  import(new URL('model/scripted-model.ts', source)),
]);

const fixture = JSON.parse(
  await readFile(new URL('fixtures/onboarding.json', root), 'utf8'),
);
const prompt = '请概括入职笔记';
const deltas = fixture.model.rounds[0].filter((frame) => frame.type === 'text_delta');
const answer = deltas.map((frame) => frame.text).join('');
const completed = { type: 'turn_end', reason: 'completed' };

function turnInput(model) {
  return {
    prompt,
    model,
    notes: fixture.notes,
    signal: new AbortController().signal,
    session: createSession('chapter-01'),
  };
}

test(`${implementation} CLI renders the fixture answer through its own entry`, () => {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  const result = spawnSync(process.execPath, [entry, '--prompt', prompt], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `${answer}\n`);
  assert.equal(result.stderr, '');
});

test(`${implementation} sends one model request and records both messages`, async () => {
  const model = new ScriptedModel(fixture.model.rounds);
  const input = turnInput(model);
  const initialMessages = input.session.messages;
  const events = await Array.fromAsync(runAgentLoop(input));

  assert.equal(deltas.length, 2);
  assert.deepEqual(events, [...deltas, completed]);

  const userMessage = { role: 'user', content: prompt };
  assert.equal(model.requests.length, 1);
  assert.deepEqual(model.requests[0].messages, [userMessage]);
  assert.deepEqual(model.requests[0].toolSchemas, []);
  assert.strictEqual(model.requests[0].signal, input.signal);
  assert.deepEqual(initialMessages, []);
  assert.deepEqual(input.session.messages, [
    userMessage,
    { role: 'assistant', content: answer, toolCalls: [] },
  ]);
});

test(`${implementation} forwards the first chunk before reading the second`, async () => {
  const first = { type: 'text_delta', text: '第一段' };
  const second = { type: 'text_delta', text: '第二段' };
  let firstSeen = false;
  const model = {
    async *stream() {
      yield first;
      assert.ok(firstSeen, '核心先向调用方交付第一段，再读取第二段');
      yield second;
      yield { type: 'model_end' };
    },
  };
  const events = runAgentLoop(turnInput(model));

  assert.deepEqual(await events.next(), { done: false, value: first });
  firstSeen = true;
  assert.deepEqual(await Array.fromAsync(events), [second, completed]);
});

test(`${implementation} reports a stream that ends without model_end`, async () => {
  const first = { type: 'text_delta', text: '只有一段' };
  const model = {
    async *stream() {
      yield first;
    },
  };
  const events = runAgentLoop(turnInput(model));

  assert.deepEqual(await events.next(), { done: false, value: first });
  await assert.rejects(events.next(), /model_end/);
});

test(`${implementation} propagates an error raised by the model`, async () => {
  const model = {
    async *stream() {
      throw new Error('fixture model error');
    },
  };

  await assert.rejects(runAgentLoop(turnInput(model)).next(), /fixture model error/);
});
