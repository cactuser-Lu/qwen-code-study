import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { events, implementation, json, session, web } from './web-advanced-fixture.mjs';

test('renders partial and final GFM text as React HTML and treats remote markup as untrusted', { timeout: 15_000 }, async (t) => {
  const vite = await createServer({
    root: fileURLToPath(new URL(`../${implementation()}/web/`, import.meta.url)),
    configFile: false, esbuild: { jsx: 'automatic' },
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });
  t.after(() => vite.close());
  const { Markdown } = await vite.ssrLoadModule('/src/chat/Markdown.tsx');
  const render = (text) => renderToStaticMarkup(createElement(Markdown, { text }));
  const origin = await web(t);
  const turn = await session(origin);
  const response = await json(turn + '/turns', 'POST', { prompt: '用 Markdown 展示学习任务', modelId: 'demo' });
  let source = '';
  let partial = false;
  for await (const event of events(response)) {
    if (event.type !== 'text_delta') continue;
    source += event.text;
    if (!partial && source.includes('## 行内元素')) {
      assert.match(render(source), /<h1>Markdown 渲染验收样例<\/h1>/);
      assert.doesNotMatch(render(source), /<table>/);
      partial = true;
    }
  }
  assert.equal(partial, true);
  const result = render(source);
  for (const pattern of [/<table>/, /<pre><code/, /type="checkbox"/, /<blockquote>/]) assert.match(result, pattern);
  const untrusted = render('<script>window.bad=true</script>\n\n[unsafe](javascript:alert%281%29)\n\n![track](https://example.invalid/pixel)');
  assert.doesNotMatch(untrusted, /<script|href="javascript:|<img/);
});
