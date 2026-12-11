import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { events, json, listen, session, web } from './web-advanced-fixture.mjs';

test('switches between demo and authenticated model requests without exposing the key', { timeout: 10_000 }, async (t) => {
  const captured = [];
  const upstream = await listen(createServer(async (request, response) => {
    captured.push({ auth: request.headers.authorization, body: JSON.parse(Buffer.concat(await Array.fromAsync(request))) });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [content, finish_reason] of [['供应方', null], ['返回', 'stop']]) {
      response.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
  }));
  t.after(upstream.close);
  const origin = await web(t);
  const url = origin + '/api/model-settings';
  assert.deepEqual((await (await fetch(url)).json()).options.map(({ id }) => id), ['demo']);
  const endpoint = upstream.origin + '/v1/chat/completions';
  const key = 'local-test-auth-token';
  const setup = await json(url, 'PUT', { endpoint, models: ['qwen-alpha', 'qwen-beta'], apiKey: key });
  assert.equal(setup.status, 200);
  const settings = await setup.json();
  assert.equal(settings.provider.hasKey, true);
  assert.equal(JSON.stringify(settings).includes(key), false);
  assert.deepEqual(settings.options.map(({ id }) => id), ['demo', 'chat:qwen-alpha', 'chat:qwen-beta']);
  const turn = await session(origin);
  const run = (modelId, prompt) => json(turn + '/turns', 'POST', { modelId, prompt });
  const demo = await Array.fromAsync(events(await run('demo', '本地问题')));
  assert.equal(demo.at(-1).reason, 'completed');
  assert.equal(captured.length, 0);
  const remote = await Array.fromAsync(events(await run('chat:qwen-beta', '真实路径测试')));
  assert.deepEqual(remote.filter(({ type }) => type === 'text_delta').map(({ text }) => text), ['供应方', '返回']);
  assert.equal(captured[0].auth, `Bearer ${key}`);
  assert.equal(captured[0].body.model, 'qwen-beta');
  assert.equal(captured[0].body.messages[0].content, '本地问题');
  assert.equal((await (await fetch(turn)).json()).session.modelId, 'chat:qwen-beta');
  assert.equal((await run('chat:unknown', '不应发送请求')).status, 400);
  assert.equal((await json(url, 'PUT', { endpoint: 'https://example.com/chat/completions', models: ['new'] })).status, 400);
  const retained = await json(url, 'PUT', { endpoint, models: ['qwen-beta'] });
  assert.equal((await retained.json()).provider.hasKey, true);
  const cleared = await json(url, 'PUT', { endpoint, models: ['qwen-beta'], clearKey: true });
  assert.equal((await cleared.json()).provider.hasKey, false);
  assert.equal(captured.length, 1);
});
