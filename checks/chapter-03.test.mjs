import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-03.test.mjs [reference|handlewriting]');
}

const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [
  { runAgentLoop }, { createUpdateNoteModel }, { createNoteWorkspace },
  { createUpdateNoteTool }, { createToolRegistry }, { createPermissionPolicy }, { runTool },
] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('model/update-note-scenario.ts', source)),
  import(new URL('storage/note-workspace.ts', source)),
  import(new URL('tools/update-note.ts', source)),
  import(new URL('tools/tool-registry.ts', source)),
  import(new URL('permissions/policy.ts', source)),
  import(new URL('tools/tool-runner.ts', source)),
]);

const { notes } = JSON.parse(await readFile(new URL('fixtures/onboarding.json', root), 'utf8'));
const original = notes.onboarding;
const prompt = '修改入职笔记标题';
const call = {
  callId: 'u1',
  name: 'update_note',
  arguments: { id: 'onboarding', title: '入职准备清单' },
};
const success = { callId: 'u1', status: 'success', output: call.arguments.title };

function prepare() {
  const model = createUpdateNoteModel();
  const workspace = createNoteWorkspace(notes);
  const writes = [];
  const tool = createUpdateNoteTool({
    ...workspace,
    updateTitle(id, title) {
      writes.push({ id, title });
      return workspace.updateTitle(id, title);
    },
  });
  return {
    input: {
      prompt, model, notes, registry: createToolRegistry([tool]),
      signal: new AbortController().signal,
    },
    workspace,
    writes,
  };
}

function assertRoundTwo(model, events, result, text) {
  assert.equal(model.requests.length, 2);
  assert.deepEqual(model.requests[1].messages, [
    { role: 'user', content: prompt },
    { role: 'assistant', content: '', toolCalls: [call] },
    { role: 'tool', result },
  ]);
  assert.deepEqual(events, [
    { type: 'tool_requested', call },
    { type: 'tool_result', result },
    { type: 'text_delta', text },
    { type: 'turn_end', reason: 'completed' },
  ]);
}

test(`${implementation} CLI reports approved, denied, and unavailable approvals`, () => {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  for (const [approval, expected] of [
    ['approve', '已更新笔记标题：入职准备清单'],
    ['deny', '未更新笔记：宿主拒绝审批。'],
    [undefined, '未更新笔记：宿主无法提供审批。'],
  ]) {
    const args = approval ? ['--approval', approval] : [];
    const result = spawnSync(process.execPath, [entry, '--prompt', prompt, '--scenario', 'update-note', ...args], {
      cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, `${expected}\n`);
  }
});

test(`${implementation} waits for approval, writes once, then feeds u1 back`, { timeout: 2000 }, async () => {
  const { input, workspace, writes } = prepare();
  const entered = Promise.withResolvers();
  const approval = Promise.withResolvers();
  const events = Array.fromAsync(runAgentLoop({
    ...input,
    approval: {
      request(pending, signal) {
        entered.resolve({ pending, signal });
        return approval.promise;
      },
    },
  }));
  try {
    const pending = await Promise.race([
      entered.promise,
      events.then(() => assert.fail('The turn completed without an approval request')),
    ]);
    assert.deepEqual(pending.pending, call);
    assert.strictEqual(pending.signal, input.signal);
    assert.deepEqual(writes, []);
    assert.deepEqual(workspace.read('onboarding'), original);
    assert.equal(input.model.requests.length, 1);
  } finally {
    approval.resolve(true);
  }
  assertRoundTwo(input.model, await events, success, '已更新笔记标题：入职准备清单');
  assert.deepEqual(writes, [call.arguments]);
  assert.deepEqual(workspace.read('onboarding'), { ...original, title: call.arguments.title });
  assert.equal(notes.onboarding.title, '入职笔记');
});

test(`${implementation} returns a paired rejection with zero writes when the host says no`, async () => {
  const { input, workspace, writes } = prepare();
  let requests = 0;
  const events = await Array.fromAsync(runAgentLoop({
    ...input, approval: { async request() { requests++; return false; } },
  }));
  const result = { callId: 'u1', status: 'rejected', message: '宿主拒绝审批。' };
  assertRoundTwo(input.model, events, result, '未更新笔记：宿主拒绝审批。');
  assert.equal(requests, 1);
  assert.deepEqual(writes, []);
  assert.deepEqual(workspace.read('onboarding'), original);
});

test(`${implementation} fails closed and still feeds back when there is no approval host`, async () => {
  const { input, workspace, writes } = prepare();
  const events = await Array.fromAsync(runAgentLoop(input));
  const result = { callId: 'u1', status: 'rejected', message: '宿主无法提供审批。' };
  assertRoundTwo(input.model, events, result, '未更新笔记：宿主无法提供审批。');
  assert.deepEqual(input.model.requests[0].toolSchemas.map((schema) => schema.name), ['update_note']);
  assert.deepEqual(writes, []);
  assert.deepEqual(workspace.read('onboarding'), original);
});

test(`${implementation} makes deny win over ask and allow`, async () => {
  const { input, writes } = prepare();
  const policy = createPermissionPolicy({
    allow: ['update_note'], ask: ['update_note'], deny: ['update_note'],
  });
  const events = await Array.fromAsync(runAgentLoop({
    ...input, policy, approval: { async request() { assert.fail('deny reached the host'); } },
  }));
  const result = { callId: 'u1', status: 'rejected', message: '权限规则禁止执行。' };
  assertRoundTwo(input.model, events, result, '未更新笔记：权限规则禁止执行。');
  assert.equal(createPermissionPolicy({ allow: ['update_note'], ask: ['update_note'] }).decide(call), 'ask');
  assert.deepEqual(writes, []);
});

test(`${implementation} permits a matching explicit allow rule without consulting the host`, async () => {
  const { input, writes } = prepare();
  const events = await Array.fromAsync(runAgentLoop({
    ...input, policy: createPermissionPolicy({ allow: ['update_note'] }),
  }));
  assertRoundTwo(input.model, events, success, '已更新笔记标题：入职准备清单');
  assert.deepEqual(writes, [call.arguments]);
});

test(`${implementation} validates arguments before requesting approval`, async () => {
  const { input, writes } = prepare();
  let requests = 0;
  const result = await runTool({ ...call, arguments: { id: 'onboarding', title: '   ' } }, {
    registry: input.registry,
    signal: input.signal,
    approval: { async request() { requests++; return true; } },
  });
  assert.equal(result.callId, 'u1');
  assert.equal(result.status, 'error');
  assert.equal(requests, 0);
  assert.deepEqual(writes, []);
});
