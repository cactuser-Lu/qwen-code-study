import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-02.test.mjs [reference|handlewriting]');
}

const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [
  { runAgentLoop }, { createSession }, { createReadNoteModel }, { ScriptedModel },
  { createNoteWorkspace }, { createReadNoteTool }, { createToolRegistry }, { runTool },
] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('core/session.ts', source)),
  import(new URL('model/read-note-scenario.ts', source)),
  import(new URL('model/scripted-model.ts', source)),
  import(new URL('storage/note-workspace.ts', source)),
  import(new URL('tools/read-note.ts', source)),
  import(new URL('tools/tool-registry.ts', source)),
  import(new URL('tools/tool-runner.ts', source)),
]);

const { notes } = JSON.parse(await readFile(new URL('fixtures/onboarding.json', root), 'utf8'));
const prompt = '读取入职笔记';
const call = { callId: 'r1', name: 'read_note', arguments: { id: 'onboarding' } };
const end = { type: 'model_end' };
const user = { role: 'user', content: prompt };
const delta = (text) => ({ type: 'text_delta', text });

function prepare(model, sourceNotes = notes) {
  const workspace = createNoteWorkspace(sourceNotes);
  const reads = [];
  const tool = createReadNoteTool({
    ...workspace,
    read(id) {
      reads.push(id);
      return workspace.read(id);
    },
  });
  return {
    input: {
      prompt, model, notes: sourceNotes, registry: createToolRegistry([tool]),
      session: createSession('chapter-02'), signal: new AbortController().signal,
    },
    reads,
  };
}

test(`${implementation} CLI runs the read-note scenario`, () => {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  const result = spawnSync(process.execPath, [entry, '--prompt', prompt, '--scenario', 'read-note'], {
    cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `已读取笔记：\n${notes.onboarding.title}\n${notes.onboarding.body}\n`);
  assert.equal(result.stderr, '');
});

test(`${implementation} reads once, pairs r1, and retains the exchange for a follow-up`, async () => {
  const model = createReadNoteModel();
  const { input, reads } = prepare(model);
  const events = await Array.fromAsync(runAgentLoop(input));
  const output = `${notes.onboarding.title}\n${notes.onboarding.body}`;
  const result = { callId: 'r1', status: 'success', output };
  const assistantCall = { role: 'assistant', content: '', toolCalls: [call] };
  const toolMessage = { role: 'tool', result };
  assert.deepEqual(reads, ['onboarding']);
  assert.deepEqual(events, [
    { type: 'tool_requested', call }, { type: 'tool_result', result },
    delta('已读取笔记：\n'), delta(output), { type: 'turn_end', reason: 'completed' },
  ]);
  assert.equal(model.requests.length, 2);
  assert.deepEqual(model.requests[0].messages, [user]);
  assert.deepEqual(model.requests[0].toolSchemas.map((schema) => schema.name), ['read_note']);
  assert.deepEqual(model.requests[1].messages, [user, assistantCall, toolMessage]);
  const final = { role: 'assistant', content: `已读取笔记：\n${output}`, toolCalls: [] };
  assert.deepEqual(input.session.messages, [user, assistantCall, toolMessage, final]);

  const followUp = new ScriptedModel([[delta('已读过。'), end]]);
  await Array.fromAsync(runAgentLoop({ ...input, prompt: '刚才读了什么？', model: followUp }));
  assert.deepEqual(followUp.requests[0].messages, [
    user, assistantCall, toolMessage, final, { role: 'user', content: '刚才读了什么？' },
  ]);
  assert.deepEqual(reads, ['onboarding']);
});

test(`${implementation} second round uses the changed note body`, async () => {
  const body = '测试换入的笔记正文。';
  const model = createReadNoteModel();
  const { input, reads } = prepare(model, { onboarding: { ...notes.onboarding, body } });
  const events = await Array.fromAsync(runAgentLoop(input));
  const output = `${notes.onboarding.title}\n${body}`;
  assert.equal(model.requests[1].messages.at(-1).result.output, output);
  assert.deepEqual(events.filter((event) => event.type === 'text_delta'), [
    delta('已读取笔记：\n'), delta(output),
  ]);
  assert.deepEqual(reads, ['onboarding']);
});

test(`${implementation} keeps arguments and call IDs separate for two reads`, async () => {
  const nextCall = { ...call, callId: 'r2', arguments: { id: 'second' } };
  const model = new ScriptedModel([
    [{ type: 'tool_call', call }, { type: 'tool_call', call: nextCall }, end],
    [delta('读完。'), end],
  ]);
  const { input, reads } = prepare(model, { ...notes, second: { title: '第二份', body: '不同内容' } });
  const events = await Array.fromAsync(runAgentLoop(input));
  const results = model.requests[1].messages.filter((message) => message.role === 'tool');
  assert.deepEqual(reads, ['onboarding', 'second']);
  assert.deepEqual(results.map(({ result }) => [result.callId, result.output]), [
    ['r1', `${notes.onboarding.title}\n${notes.onboarding.body}`], ['r2', '第二份\n不同内容'],
  ]);
  assert.deepEqual(events.slice(0, 4).map((event) => event.type), [
    'tool_requested', 'tool_result', 'tool_requested', 'tool_result',
  ]);
});

test(`${implementation} rejects invalid arguments and unknown tools without reading`, async () => {
  const { input, reads } = prepare(createReadNoteModel());
  const options = { registry: input.registry, signal: input.signal };
  const invalid = await runTool({ ...call, arguments: { id: 42 } }, options);
  const unknown = await runTool({ ...call, callId: 'r2', name: 'unknown_tool' }, options);
  assert.deepEqual([invalid.callId, invalid.status, unknown.callId, unknown.status], [
    'r1', 'error', 'r2', 'error',
  ]);
  assert.deepEqual(reads, []);
});

test(`${implementation} never executes calls from an incomplete model round`, async () => {
  const model = new ScriptedModel([[{ type: 'tool_call', call }]]);
  const { input, reads } = prepare(model);
  await assert.rejects(Array.fromAsync(runAgentLoop(input)), /model_end/);
  assert.deepEqual(reads, []);
  assert.deepEqual(input.session.messages, [user]);
});
