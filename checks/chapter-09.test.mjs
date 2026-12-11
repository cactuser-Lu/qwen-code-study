import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length) {
  throw new Error('用法：node checks/chapter-09.test.mjs [reference|handlewriting]');
}
const root = new URL('../', import.meta.url);
const { createStudyServer } = await import(new URL(`${implementation}/src/server/study-server.ts`, root));

test(`${implementation} builds and serves the React shell and same-origin turn API`, { timeout: 15_000 }, async (t) => {
  const temporary = await realpath(tmpdir());
  const scratch = await realpath(await mkdtemp(join(temporary, 'qwen-study-web-build-')));
  const withinTemp = relative(temporary, scratch);
  assert.ok(withinTemp.startsWith('qwen-study-web-build-') && !withinTemp.includes(sep) && !isAbsolute(withinTemp));
  const output = join(scratch, 'web');
  const server = createStudyServer({ dataDirectory: join(scratch, 'data'), webDirectory: output, notes: {} });
  t.after(async () => {
    if (server.listening) {
      const closing = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closing;
    }
    await rm(scratch, { recursive: true, force: true });
  });
  const vite = fileURLToPath(new URL('node_modules/vite/bin/vite.js', root));
  const build = spawnSync(process.execPath, [
    vite, 'build', '--configLoader', 'native', '--mode', implementation, '--outDir', output,
  ], { cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10_000 });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr || build.stdout);

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  const page = await fetch(origin);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  const html = await page.text();
  assert.match(html, /<title>Qwen Study · Web Shell<\/title>/);
  assert.match(html, /id="root"/);
  for (const [extension, mime] of [['js', /^text\/javascript/], ['css', /^text\/css/]]) {
    const asset = new RegExp(`["'](/assets/[^"']+\\.${extension})["']`).exec(html);
    assert.ok(asset, `Missing bundled ${extension}`);
    const response = await fetch(origin + asset[1]);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), mime);
    assert.ok((await response.text()).length > 100);
  }
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const created = await fetch(`${origin}/api/sessions`, { method: 'POST', headers, body: '{}' });
  assert.equal(created.status, 201);
  const { id } = await created.json();
  const turn = await fetch(`${origin}/api/sessions/${id}/turns`, {
    method: 'POST', headers, body: JSON.stringify({ prompt: '你好' }),
  });
  assert.match(turn.headers.get('content-type'), /^text\/event-stream/);
  assert.match(await turn.text(), /"type":"turn_end","reason":"completed"/);
});
