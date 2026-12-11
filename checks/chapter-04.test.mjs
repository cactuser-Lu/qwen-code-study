import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-04.test.mjs [reference|handlewriting]');
}
const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [
  { runAgentLoop }, { createSession }, { ScriptedModel }, { createNoteWorkspace },
  { createUpdateNoteTool }, { createToolRegistry },
] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('core/session.ts', source)),
  import(new URL('model/scripted-model.ts', source)),
  import(new URL('storage/note-workspace.ts', source)),
  import(new URL('tools/update-note.ts', source)),
  import(new URL('tools/tool-registry.ts', source)),
]);

const { notes } = JSON.parse(await readFile(new URL('fixtures/onboarding.json', root), 'utf8'));
const call = { callId: 'u1', name: 'update_note', arguments: { id: 'onboarding', title: '新的标题' } };
const second = { ...call, callId: 'u2', arguments: { ...call.arguments, title: '第二个标题' } };
const end = { type: 'model_end' };
const request = (toolCall) => ({ type: 'tool_call', call: toolCall });
const round = (...calls) => [...calls.map(request), end];
const turnEnd = (reason) => ({ type: 'turn_end', reason });
const success = { callId: 'u1', status: 'success', output: call.arguments.title };
const approval = { async request() { return true; } };

function setup(model, beforeWrite) {
  const controller = new AbortController();
  const session = createSession('chapter-04');
  const workspace = createNoteWorkspace(notes);
  const writes = [];
  const tool = createUpdateNoteTool({
    ...workspace,
    updateTitle(id, title) {
      writes.push({ id, title });
      return workspace.updateTitle(id, title);
    },
  });
  const registered = beforeWrite ? {
    ...tool,
    async execute(args, signal) {
      await beforeWrite(signal);
      return tool.execute(args, signal);
    },
  } : tool;
  return {
    controller, session, workspace, writes,
    input: {
      prompt: '修改入职笔记标题', model, notes, session, approval,
      registry: createToolRegistry([registered]), signal: controller.signal,
    },
  };
}

const resultsOf = (events) => events.filter(({ type }) => type === 'tool_result').map(({ result }) => result);

test(`${implementation} CLI prints a budget termination and exits nonzero`, () => {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  const result = spawnSync(process.execPath, [
    entry, '--prompt', '修改入职笔记标题', '--scenario', 'update-note',
    '--approval', 'approve', '--max-model-rounds', '1',
  ], { cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /模型轮次预算已耗尽/);
});

test(`${implementation} budget permits the last tool batch and forbids the next model request`, async () => {
  const model = new ScriptedModel([round(call), [end]]);
  const { input, writes, session } = setup(model);
  const events = await Array.fromAsync(runAgentLoop({ ...input, maxModelRounds: 1 }));
  assert.equal(model.requests.length, 1);
  assert.deepEqual(writes, [call.arguments]);
  assert.deepEqual(session.messages.at(-1), { role: 'tool', result: success });
  assert.deepEqual(events.at(-1), turnEnd('budget_exhausted'));
});

test(`${implementation} zero budget and a pre-aborted signal both prevent the first request`, async () => {
  const model = new ScriptedModel([round(call)]);
  const { input, writes, controller } = setup(model);
  assert.deepEqual(await Array.fromAsync(runAgentLoop({ ...input, maxModelRounds: 0 })), [
    turnEnd('budget_exhausted'),
  ]);
  controller.abort();
  assert.deepEqual(await Array.fromAsync(runAgentLoop(input)), [turnEnd('cancelled')]);
  assert.equal(model.requests.length, 0);
  assert.deepEqual(writes, []);
});

test(`${implementation} stops a stalled model without executing an incomplete batch`, { timeout: 2000 }, async () => {
  const parked = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const model = {
    async *stream() {
      yield request(call);
      parked.resolve();
      await resume.promise;
      yield end;
    },
  };
  const { controller, input, writes, session } = setup(model);
  const task = Array.fromAsync(runAgentLoop(input));
  try {
    await parked.promise;
    controller.abort();
    assert.deepEqual(await task, [turnEnd('cancelled')]);
    assert.deepEqual(writes, []);
    assert.deepEqual(session.messages.map(({ role }) => role), ['user']);
  } finally {
    resume.resolve();
  }
});

test(`${implementation} cancellation during approval prevents late approval and sibling writes`, { timeout: 2000 }, async () => {
  const model = new ScriptedModel([round(call, second), [end]]);
  const { controller, input, workspace, writes, session } = setup(model);
  const pending = Promise.withResolvers();
  const decision = Promise.withResolvers();
  const requested = [];
  const task = Array.fromAsync(runAgentLoop({
    ...input,
    approval: { request(toolCall) { requested.push(toolCall.callId); pending.resolve(); return decision.promise; } },
  }));
  try {
    await pending.promise;
    controller.abort();
    const events = await task;
    assert.deepEqual(events.at(-1), turnEnd('cancelled'));
    assert.deepEqual(events.filter(({ type }) => type === 'tool_requested').map(({ call }) => call.callId), ['u1']);
    assert.deepEqual(resultsOf(events).map(({ callId, status }) => [callId, status]), [
      ['u1', 'cancelled'], ['u2', 'cancelled'],
    ]);
    assert.deepEqual(session.messages.filter(({ role }) => role === 'tool').map(({ result }) => result), resultsOf(events));
    assert.equal(model.requests.length, 1);
  } finally {
    decision.resolve(true);
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requested, ['u1']);
  assert.deepEqual(writes, []);
  assert.deepEqual(workspace.read('onboarding'), notes.onboarding);
});

test(`${implementation} retains a write already in flight and cancels the following call`, { timeout: 2000 }, async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const model = new ScriptedModel([round(call, second), [end]]);
  const { controller, input, writes } = setup(model, (signal) => {
    assert.equal(signal.aborted, false);
    started.resolve();
    return release.promise;
  });
  const task = Array.fromAsync(runAgentLoop(input));
  try {
    await started.promise;
    controller.abort();
  } finally {
    release.resolve();
  }
  const events = await task;
  assert.deepEqual(resultsOf(events).map(({ callId, status }) => [callId, status]), [
    ['u1', 'success'], ['u2', 'cancelled'],
  ]);
  assert.deepEqual(writes, [call.arguments]);
  assert.equal(model.requests.length, 1);
  assert.deepEqual(events.at(-1), turnEnd('cancelled'));
});

test(`${implementation} deduplicates one callId in a batch and across model rounds`, async () => {
  const changed = { ...second, callId: call.callId };
  const model = new ScriptedModel([round(call, changed), round(changed), [end]]);
  const { input, writes } = setup(model);
  let approvalCount = 0;
  const events = await Array.fromAsync(runAgentLoop({
    ...input, approval: { async request() { approvalCount++; return true; } },
  }));
  assert.equal(model.requests.length, 3);
  assert.equal(approvalCount, 1);
  assert.deepEqual(writes, [call.arguments]);
  assert.equal(events.filter(({ type }) => type === 'tool_requested').length, 1);
  assert.deepEqual(resultsOf(events), [success, success]);
  const history = model.requests[2].messages;
  assert.deepEqual(history.filter(({ role }) => role === 'assistant').map(({ toolCalls }) => toolCalls), [
    [call], [call],
  ]);
  assert.deepEqual(events.at(-1), turnEnd('completed'));
});
