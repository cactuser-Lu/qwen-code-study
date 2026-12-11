import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length) {
  throw new Error('用法：node checks/chapter-08.test.mjs [reference|handlewriting]');
}
const source = new URL(`../${implementation}/src/`, import.meta.url);
const { createStudyServer } = await import(new URL('server/study-server.ts', source));
const { readSseData } = await import(new URL('model/chat-sse.ts', source));
const notes = { onboarding: { title: '入职笔记', body: '先运行本地测试。' } };

async function setup(t) {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'qwen-study-http-'));
  const running = new Set();
  async function close(server) {
    if (!running.delete(server)) return;
    const closing = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closing;
  }
  t.after(async () => {
    await Promise.all([...running].map(close));
    for (const file of await readdir(dataDirectory)) await unlink(join(dataDirectory, file));
    await rmdir(dataDirectory);
  });
  async function serve(createModel) {
    const server = createStudyServer({ dataDirectory, notes, createModel });
    running.add(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const sessions = `http://127.0.0.1:${server.address().port}/api/sessions`;
    return { sessions, close: () => close(server) };
  }
  return { serve, dataDirectory };
}

function request(url, method, body, signal) {
  return fetch(url, {
    method, signal,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function create(sessions) {
  const response = await request(sessions, 'POST', {});
  assert.equal(response.status, 201);
  return response.json();
}

async function readTurn(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/event-stream/);
  const frames = await Array.fromAsync(readSseData(response.body), JSON.parse);
  assert.deepEqual(frames.at(-1), { type: 'turn_end', reason: 'completed' });
  return frames;
}

test(`${implementation} creates, lists, renames and deletes Web sessions`, { timeout: 5000 }, async (t) => {
  const { serve, dataDirectory } = await setup(t);
  const { sessions } = await serve();
  assert.deepEqual(await (await fetch(sessions)).json(), []);
  const { id, title } = await create(sessions);
  assert.equal(title, '新会话');
  const detail = `${sessions}/${id}`;
  assert.deepEqual((await (await fetch(detail)).json()).messages, []);
  assert.equal((await request(detail, 'PATCH', { title: ' ' })).status, 400);
  assert.equal((await request(detail, 'PATCH', { title: '复习' })).status, 200);
  assert.equal((await (await fetch(sessions)).json())[0].title, '复习');
  await readTurn(await request(`${detail}/turns`, 'POST', { prompt: '测试删除' }));
  assert.equal((await request(detail, 'DELETE')).status, 204);
  assert.equal((await fetch(detail)).status, 404);
  assert.deepEqual(await (await fetch(sessions)).json(), []);
  assert.deepEqual(await readdir(dataDirectory), []);
});

test(`${implementation} streams text and tool events, and restores isolated sessions after restart`, { timeout: 5000 }, async (t) => {
  const { serve } = await setup(t);
  const first = await serve();
  const { id } = await create(first.sessions);
  const { id: otherId } = await create(first.sessions);
  const prompt = '请读取我的入职笔记';
  const frames = await readTurn(await request(`${first.sessions}/${id}/turns`, 'POST', { prompt }));
  assert.equal(frames[0].type, 'tool_requested');
  assert.equal(frames[1].type, 'tool_result');
  assert.equal(frames[1].result.callId, frames[0].call.callId);
  assert.equal(frames[1].result.status, 'success');
  const deltas = frames.filter((frame) => frame.type === 'text_delta');
  assert.ok(deltas.length > 1);
  assert.match(deltas.map((frame) => frame.text).join(''), /先运行本地测试/);
  await first.close();

  const second = await serve();
  const saved = await (await fetch(`${second.sessions}/${id}`)).json();
  assert.equal(saved.session.title, prompt);
  assert.deepEqual(saved.messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant']);
  assert.deepEqual(saved.messages[2].result, frames[1].result);
  assert.deepEqual((await (await fetch(`${second.sessions}/${otherId}`)).json()).messages, []);
  const followup = await readTurn(await request(`${second.sessions}/${id}/turns`, 'POST', { prompt: '上一句是什么？' }));
  assert.ok(followup.every((frame) => frame.type !== 'tool_requested'));
  assert.match(followup.filter((frame) => frame.type === 'text_delta').map((frame) => frame.text).join(''), /上一条消息是「请读取我的入职笔记」/);
});

test(`${implementation} cancels a disconnected turn and rejects a concurrent mutation`, { timeout: 5000 }, async (t) => {
  const aborted = Promise.withResolvers();
  const { serve } = await setup(t);
  const { sessions } = await serve(() => ({
    async *stream({ signal }) {
      const cancel = () => aborted.resolve(signal.aborted);
      signal.addEventListener('abort', cancel, { once: true });
      yield { type: 'text_delta', text: '临时回复' };
      await aborted.promise;
      signal.throwIfAborted();
    },
  }));
  const { id } = await create(sessions);
  const detail = `${sessions}/${id}`;
  const controller = new AbortController();
  const response = await request(`${detail}/turns`, 'POST', { prompt: '取消测试' }, controller.signal);
  const reader = readSseData(response.body);
  assert.match((await reader.next()).value, /临时回复/);
  assert.equal((await request(`${detail}/turns`, 'POST', { prompt: '第二轮' })).status, 409);
  assert.equal((await request(detail, 'DELETE')).status, 409);
  controller.abort();
  assert.equal(await aborted.promise, true);
  await reader.return();
  let renamed;
  for (let index = 0; index < 20; index += 1) {
    renamed = await request(detail, 'PATCH', { title: '已释放' });
    if (renamed.status !== 409) break;
    await setImmediate();
  }
  assert.equal(renamed.status, 200);
  assert.deepEqual((await (await fetch(detail)).json()).messages, []);
});

test(`${implementation} refuses foreign origins and malformed session requests`, { timeout: 5000 }, async (t) => {
  const { serve } = await setup(t);
  const { sessions } = await serve();
  const foreign = await fetch(sessions, {
    method: 'POST', headers: { Origin: 'https://example.invalid', 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(foreign.status, 403);
  assert.equal((await request(sessions, 'POST', ['unexpected'])).status, 400);
  assert.equal((await fetch(sessions, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(`${sessions}/not-an-id`)).status, 404);
  assert.deepEqual(await (await fetch(sessions)).json(), []);
});
