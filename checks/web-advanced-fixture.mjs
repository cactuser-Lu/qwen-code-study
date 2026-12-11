import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

export function implementation() {
  const [variant = 'reference', ...extra] = process.argv.slice(2);
  if (!['reference', 'handlewriting'].includes(variant) || extra.length) throw new Error('Expected reference or handlewriting');
  return variant;
}
export const source = new URL(`../${implementation()}/src/`, import.meta.url);
export const { createStudyServer } = await import(new URL('server/study-server.ts', source));
export const { readSseData } = await import(new URL('model/chat-sse.ts', source));

export async function scratch(t) {
  const temp = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temp, 'qwen-study-advanced-')));
  const member = relative(temp, root);
  if (!member.startsWith('qwen-study-advanced-') || isAbsolute(member) || member.includes(sep)) {
    throw new Error('Unexpected scratch directory');
  }
  return { root, clean: () => rm(root, { recursive: true, force: true }) };
}

export async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close() {
      const closing = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      return closing;
    },
  };
}

export async function web(t, options = {}) {
  const area = await scratch(t);
  const host = await listen(createStudyServer({ notes: {}, dataDirectory: join(area.root, 'data'), ...options }));
  t.after(async () => { await host.close(); await area.clean(); });
  return host.origin;
}

export const json = (url, method, body, signal) => fetch(url, {
  method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
});

export async function session(origin) {
  const url = origin + '/api/sessions';
  const response = await json(url, 'POST', {});
  if (response.status !== 201) throw new Error('Could not create session');
  return url + '/' + (await response.json()).id;
}

export async function* events(response) {
  if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error(`Expected SSE, got ${response.status} ${await response.text()}`);
  }
  for await (const data of readSseData(response.body)) yield JSON.parse(data);
}
