import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-06.test.mjs [reference|handlewriting]');
}

const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [
  { runAgentLoop }, { createChatCompletionsModel }, { createNoteWorkspace },
  { createReadNoteTool }, { createToolRegistry },
] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('model/chat-completions.ts', source)),
  import(new URL('storage/note-workspace.ts', source)),
  import(new URL('tools/read-note.ts', source)),
  import(new URL('tools/tool-registry.ts', source)),
]);

const notes = {
  onboarding: { title: '入职笔记', body: '先浏览项目资料。' },
  second: { title: '复习笔记', body: '再运行本地验收。' },
};
const prompt = '请读笔记';
const chunk = (delta, finish_reason = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
const encode = (value) => `data: ${JSON.stringify(value)}\r\n\r\n`;
const done = 'data: [DONE]\r\n\r\n';
const toolDelta = (index, args, id) => ({
  index,
  ...(id === undefined ? {} : { id, type: 'function' }),
  function: { ...(id === undefined ? {} : { name: 'read_note' }), arguments: args },
});

async function serve(t, handler) {
  const requests = [];
  const failures = [];
  const server = createServer((request, response) => {
    async function reply() {
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.method, 'POST');
      assert.match(request.headers['content-type'], /application\/json/);
      assert.equal(request.headers.accept, 'text/event-stream');
      const chunks = await Array.fromAsync(request);
      requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      await handler(response, requests.length, requests.at(-1));
    }
    void reply().catch((error) => {
      failures.push(error);
      response.destroy();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    const closing = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closing;
    assert.deepEqual(failures, []);
  });
  return { endpoint: new URL(`http://127.0.0.1:${server.address().port}/v1/chat/completions`), requests };
}

function begin(response) {
  response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
}

function setup(endpoint) {
  const controller = new AbortController();
  const workspace = createNoteWorkspace(notes);
  const reads = [];
  const tool = createReadNoteTool({
    ...workspace,
    read(id) {
      reads.push(id);
      return workspace.read(id);
    },
  });
  const events = runAgentLoop({
    prompt, notes, model: createChatCompletionsModel({ endpoint, model: 'chapter-06-test' }),
    registry: createToolRegistry([tool]), signal: controller.signal,
  });
  return { controller, events, reads };
}

test(`${implementation} CLI streams text with split UTF-8, CRLF and an SSE data continuation`, async (t) => {
  const { endpoint, requests } = await serve(t, async (response) => {
    begin(response);
    const bytes = Buffer.from(': heartbeat\r\n' + encode(chunk({ content: '第一段' })));
    const split = bytes.indexOf(Buffer.from('第')) + 1;
    response.write(bytes.subarray(0, split));
    await setImmediate();
    response.write(bytes.subarray(split, -1));
    await setImmediate();
    response.end('\n' + 'data: {"choices":[\r\ndata: {"index":0,"delta":{"content":"第二段"}}]}\r\n\r\n' +
      encode(chunk({}, 'stop')) + encode({ choices: [], usage: {} }) + done);
  });
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [
    fileURLToPath(new URL('cli/main.ts', source)), '--prompt', prompt,
    '--chat-endpoint', endpoint.href, '--chat-model', 'loopback-demo',
  ], { cwd: fileURLToPath(root), timeout: 5000 });
  assert.equal(stdout, '第一段第二段\n');
  assert.equal(stderr, '');
  assert.deepEqual(requests, [{
    model: 'loopback-demo', stream: true, messages: [{ role: 'user', content: prompt }],
  }]);
});

test(`${implementation} releases no tools before DONE, then feeds interleaved calls back in index order`, { timeout: 5000 }, async (t) => {
  const remainder = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { endpoint, requests } = await serve(t, async (response, round) => {
    begin(response);
    if (round === 1) {
      response.write(encode(chunk({ tool_calls: [
        toolDelta(1, '{"id":"se', 'r2'), toolDelta(0, '{"id":"on', 'r1'),
      ] })) + encode(chunk({ content: '开始读取。' })));
      await remainder.promise;
      response.write(encode(chunk({
        content: '参数已送达。',
        tool_calls: [toolDelta(0, 'boarding"}'), toolDelta(1, 'cond"}')],
      })) + encode(chunk({}, 'tool_calls')));
      await finish.promise;
      response.end(done);
    } else {
      response.end(encode(chunk({ content: '两条笔记都已读取。' }, 'stop')) + done);
    }
  });
  const { events, reads } = setup(endpoint);
  try {
    assert.deepEqual((await events.next()).value, { type: 'text_delta', text: '开始读取。' });
    assert.deepEqual(reads, []);
    remainder.resolve();
    assert.deepEqual((await events.next()).value, { type: 'text_delta', text: '参数已送达。' });
    assert.deepEqual(reads, []);
    assert.equal(requests.length, 1);
    finish.resolve();

    const rest = await Array.fromAsync(events);
    assert.deepEqual(reads, ['onboarding', 'second']);
    assert.deepEqual(rest.map((event) => event.type), [
      'tool_requested', 'tool_result', 'tool_requested', 'tool_result', 'text_delta', 'turn_end',
    ]);
    assert.deepEqual(rest.at(-1), { type: 'turn_end', reason: 'completed' });
    assert.equal(requests.length, 2);
    assert.equal(requests[0].tools[0].type, 'function');
    assert.deepEqual(requests[0].tools[0].function.parameters.required, ['id']);
    const [, assistant, first, second] = requests[1].messages;
    assert.deepEqual(assistant.tool_calls.map(({ id, function: fn }) => [id, fn.name, JSON.parse(fn.arguments)]), [
      ['r1', 'read_note', { id: 'onboarding' }], ['r2', 'read_note', { id: 'second' }],
    ]);
    assert.deepEqual([first, second].map((message) => [
      message.role, message.tool_call_id, JSON.parse(message.content).output,
    ]), [
      ['tool', 'r1', '入职笔记\n先浏览项目资料。'], ['tool', 'r2', '复习笔记\n再运行本地验收。'],
    ]);
  } finally {
    remainder.resolve();
    finish.resolve();
  }
});

test(`${implementation} forwards an in-stream error after tool finish_reason without executing`, async (t) => {
  const { endpoint, requests } = await serve(t, (response) => {
    begin(response);
    response.end(encode(chunk({
      tool_calls: [toolDelta(0, '{"id":"onboarding"}', 'r1')],
    }, 'tool_calls')) + encode({ error: { message: 'loopback stream failure' } }) + done);
  });
  const { events, reads } = setup(endpoint);
  await assert.rejects(Array.fromAsync(events), /流错误.*loopback stream failure/);
  assert.deepEqual(reads, []);
  assert.equal(requests.length, 1);
});

test(`${implementation} rejects incomplete tool JSON at DONE without executing any tool`, async (t) => {
  const { endpoint } = await serve(t, (response) => {
    begin(response);
    response.end(encode(chunk({ tool_calls: [
      toolDelta(0, '{"id":"onboarding"}', 'r1'), toolDelta(1, '{"id":', 'r2'),
    ] }, 'tool_calls')) + done);
  });
  const { events, reads } = setup(endpoint);
  await assert.rejects(Array.fromAsync(events), /r2.*完整 JSON/);
  assert.deepEqual(reads, []);
});

test(`${implementation} treats EOF without DONE as a failed model round`, async (t) => {
  const { endpoint, requests } = await serve(t, (response) => {
    begin(response);
    response.end(encode(chunk({
      tool_calls: [toolDelta(0, '{"id":"onboarding"}', 'r1')],
    }, 'tool_calls')));
  });
  const { events, reads } = setup(endpoint);
  await assert.rejects(Array.fromAsync(events), /\[DONE\]/);
  assert.deepEqual(reads, []);
  assert.equal(requests.length, 1);
});

test(`${implementation} aborts the HTTP stream and discards the pending tool call`, { timeout: 5000 }, async (t) => {
  const closed = Promise.withResolvers();
  const { endpoint, requests } = await serve(t, (response) => {
    response.once('close', closed.resolve);
    begin(response);
    response.write(encode(chunk({ tool_calls: [toolDelta(0, '{"id":"on', 'r1')] })) +
      encode(chunk({ content: '正在等待。' })));
  });
  const { controller, events, reads } = setup(endpoint);
  try {
    assert.deepEqual((await events.next()).value, { type: 'text_delta', text: '正在等待。' });
    controller.abort();
    assert.deepEqual(await Array.fromAsync(events), [{ type: 'turn_end', reason: 'cancelled' }]);
    await closed.promise;
    assert.deepEqual(reads, []);
    assert.equal(requests.length, 1);
  } finally {
    controller.abort();
  }
});

test(`${implementation} surfaces an HTTP failure before any tool call`, async (t) => {
  const { endpoint } = await serve(t, (response) => {
    response.writeHead(429, { 'Content-Type': 'application/json' });
    response.end('{"error":{"message":"slow down"}}');
  });
  const { events, reads } = setup(endpoint);
  await assert.rejects(Array.fromAsync(events), /HTTP 429/);
  assert.deepEqual(reads, []);
});
