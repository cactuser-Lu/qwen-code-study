import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const [implementation = 'reference', ...extra] = process.argv.slice(2);
if (!['reference', 'handlewriting'].includes(implementation) || extra.length > 0) {
  throw new Error('用法：node checks/chapter-07.test.mjs [reference|handlewriting]');
}

const root = new URL('../', import.meta.url);
const source = new URL(`${implementation}/src/`, root);
const [
  { runAgentLoop }, { runAgentLoopOnBus }, { LoopEventBus }, { createTurnRuntime },
  { createSession }, { ScriptedModel }, { createNoteWorkspace },
  { createToolRegistry }, { createUpdateNoteTool },
] = await Promise.all([
  import(new URL('core/agent-loop.ts', source)),
  import(new URL('core/event-driven-loop.ts', source)),
  import(new URL('core/loop-event-bus.ts', source)),
  import(new URL('core/turn-runtime.ts', source)),
  import(new URL('core/session.ts', source)),
  import(new URL('model/scripted-model.ts', source)),
  import(new URL('storage/note-workspace.ts', source)),
  import(new URL('tools/tool-registry.ts', source)),
  import(new URL('tools/update-note.ts', source)),
]);

const notes = { onboarding: { title: '入职笔记', body: '阅读项目说明。' } };
const update = { callId: 'u1', name: 'update_note', arguments: { id: 'onboarding', title: '准备清单' } };
const second = { ...update, callId: 'u2', arguments: { ...update.arguments, title: '第二个标题' } };
const end = { type: 'model_end' };
const batch = (...calls) => [...calls.map((call) => ({ type: 'tool_call', call })), end];
const final = [{ type: 'text_delta', text: '本轮结束。' }, end];

const scenarios = [
  { name: 'approval', decision: true, requests: 2, approvals: 1, writes: 1, commits: 1, reason: 'completed', statuses: ['success'] },
  { name: 'rejection', decision: false, requests: 2, approvals: 1, writes: 0, commits: 1, reason: 'completed', statuses: ['rejected'] },
  { name: 'no approval host', requests: 2, approvals: 0, writes: 0, commits: 1, reason: 'completed', statuses: ['rejected'] },
  { name: 'cancelled approval and its sibling', decision: 'cancel', rounds: [batch(update, second), final],
    requests: 1, approvals: 1, writes: 0, commits: 0, reason: 'cancelled', statuses: ['cancelled', 'cancelled'] },
  { name: 'model budget', decision: true, maxModelRounds: 1, requests: 1, approvals: 1,
    writes: 1, commits: 0, reason: 'budget_exhausted', statuses: ['success'] },
  { name: 'duplicate tool calls', decision: true, rounds: [batch(update, update), batch(update), final],
    requests: 3, approvals: 1, writes: 1, commits: 1, reason: 'completed', statuses: ['success', 'success'] },
  { name: 'model error', rounds: [() => { throw new Error('injected model error'); }],
    requests: 1, approvals: 0, writes: 0, commits: 0, error: 'injected model error', statuses: [] },
];

async function exercise(scenario, orchestration) {
  const model = new ScriptedModel(scenario.rounds ?? [batch(update), final]);
  const workspace = createNoteWorkspace(notes);
  const session = createSession('chapter-07');
  const controller = new AbortController();
  const approvalStarted = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const trace = [];
  const writes = [];
  const approvals = [];
  const events = [];
  const commits = [];
  let error;

  const tool = createUpdateNoteTool({
    ...workspace,
    updateTitle(id, title) {
      const change = { id, title };
      trace.push(['write', change]);
      writes.push(change);
      return workspace.updateTitle(id, title);
    },
  });
  const approval = scenario.decision === undefined ? undefined : {
    async request(call, signal) {
      assert.strictEqual(signal, controller.signal);
      trace.push(['approval', call.callId]);
      approvals.push(call.callId);
      if (scenario.decision === 'cancel') {
        approvalStarted.resolve();
        return answer.promise;
      }
      return scenario.decision;
    },
  };
  const run = runAgentLoop({
    prompt: '修改入职笔记标题', session, notes, approval, orchestration,
    maxModelRounds: scenario.maxModelRounds, signal: controller.signal,
    registry: createToolRegistry([tool]),
    model: {
      stream(request) {
        trace.push(['model', request.messages]);
        return model.stream(request);
      },
    },
    transcript: {
      async appendTurn(id, messages) {
        trace.push(['commit', id]);
        commits.push({ id, messages });
      },
    },
  });
  const consume = (async () => {
    try {
      for await (const event of run) {
        events.push(event);
        trace.push(['event', event]);
      }
    } catch (failure) {
      error = failure.message;
    }
  })();
  if (scenario.decision === 'cancel') {
    try {
      await Promise.race([
        approvalStarted.promise,
        consume.then(() => assert.fail('The turn completed without waiting for approval')),
      ]);
      trace.push(['abort']);
      controller.abort();
      await consume;
    } finally {
      answer.resolve(true);
    }
    await setImmediate();
  } else {
    await consume;
  }
  return {
    trace, approvals, writes, commits, events, error, history: session.messages,
    requests: model.requests.map(({ messages, toolSchemas }) => ({ messages, toolSchemas })),
    finalTitle: workspace.read('onboarding').title,
  };
}

for (const scenario of scenarios) {
  test(`${implementation} compares sequential and events on ${scenario.name}`, { timeout: 5000 }, async () => {
    const sequential = await exercise(scenario, 'sequential');
    const events = await exercise(scenario, 'events');
    assert.deepEqual(events, sequential);
    assert.equal(events.requests.length, scenario.requests);
    assert.equal(events.approvals.length, scenario.approvals);
    assert.equal(events.writes.length, scenario.writes);
    assert.equal(events.commits.length, scenario.commits);
    assert.equal(events.finalTitle, scenario.writes ? update.arguments.title : notes.onboarding.title);
    assert.equal(events.events.find((event) => event.type === 'turn_end')?.reason, scenario.reason);
    assert.equal(events.error, scenario.error);
    assert.deepEqual(
      events.events.filter((event) => event.type === 'tool_result').map(({ result }) => result.status),
      scenario.statuses,
    );
  });
}

test(`${implementation} routes simultaneous event runs by ID and clears closed routes`, async () => {
  class ObservedBus extends LoopEventBus {
    opened = [];
    closed = [];
    published = [];
    open(id) {
      super.open(id);
      this.opened.push(id);
    }
    close(id) {
      super.close(id);
      this.closed.push(id);
    }
    publish(event) {
      this.published.push(event);
      return super.publish(event);
    }
  }
  const bus = new ObservedBus();
  const start = (text) => runAgentLoopOnBus(createTurnRuntime({
    prompt: text, signal: new AbortController().signal, notes,
    model: new ScriptedModel([[{ type: 'text_delta', text }, end]]),
  }), bus);
  const a = start('运行 A');
  const b = start('运行 B');
  assert.deepEqual((await a.next()).value, { type: 'text_delta', text: '运行 A' });
  assert.deepEqual((await b.next()).value, { type: 'text_delta', text: '运行 B' });
  const [aId, bId] = bus.opened;
  assert.notEqual(aId, bId);
  assert.deepEqual(await b.next(), { value: 'completed', done: true });
  await a.return();
  assert.deepEqual(bus.closed, [bId, aId]);
  assert.deepEqual(bus.published.map(({ runId, type }) => [runId, type]), [
    [aId, 'loop.started'], [bId, 'loop.started'], [bId, 'model.settled'],
  ]);
  assert.equal(bus.publish({ runId: aId, type: 'tools.settled' }), false);
  assert.equal(bus.take(bId), undefined);
});

test(`${implementation} CLI exposes both orchestrators over the existing demo`, () => {
  const entry = fileURLToPath(new URL('cli/main.ts', source));
  const run = (mode) => spawnSync(process.execPath, [
    entry, '--prompt', '修改入职笔记标题', '--scenario', 'update-note',
    '--approval', 'approve', '--orchestration', mode,
  ], { cwd: fileURLToPath(root), encoding: 'utf8', timeout: 10000 });
  const sequential = run('sequential');
  const events = run('events');
  assert.ifError(sequential.error);
  assert.ifError(events.error);
  assert.equal(sequential.status, 0, sequential.stderr);
  assert.equal(events.status, 0, events.stderr);
  assert.equal(events.stdout, sequential.stdout);
  assert.match(events.stdout, /已更新笔记标题：入职准备清单/);
});
