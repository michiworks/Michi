import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { AgentRunEventType as E, AgentRunInvocationMode, AgentRunStatus, type AgentRunDtoV1,
  type AgentRunEventV1, type AgentRunInteractionDtoV1 , type JsonValue } from 'michi-shared';
import type { NormalizedEvent } from '../src/services/chatEvents';
import type { AgentRunCoordinator } from '../src/agents/runs/agentRunCoordinator';
import { AgentRunEventBus } from '../src/agents/runs/agentRunEventBus';
import { AgentRunChatSession } from '../src/agents/runs/agentRunChatSession';
import { eventFor, normalizedRunEvent } from '../src/agents/runs/runtimeRunEvents';

const profile = { version: 1 as const, runtimeId: 'pi' };
function run(status = AgentRunStatus.Running): AgentRunDtoV1 {
  return { id: 'run', ownerUserId: 'owner', workspaceId: 'ws', invocationMode: AgentRunInvocationMode.Manual,
    effectiveDefinition: { runtimeProfile: profile }, status, resultBundle: null } as AgentRunDtoV1;
}
function stored(seq: number, type: E, payload: AgentRunEventV1['payload']): AgentRunEventV1 {
  return { version: 1, runId: 'run', seq, attemptId: 'attempt', type, payload, createdAt: seq };
}
function fixture(current: AgentRunDtoV1, history: AgentRunEventV1[], interactions: AgentRunInteractionDtoV1[] = []) {
  const events = new AgentRunEventBus();
  const calls: unknown[][] = [];
  const control = {
    inputResult: async (...args: unknown[]) => { calls.push(['input', ...args]); return { accepted: true }; },
    respondInteraction: async (...args: unknown[]) => { calls.push(['answer', ...args]); return null; },
    cancel: async (...args: unknown[]) => { calls.push(['cancel', ...args]); return true; },
  } as unknown as AgentRunCoordinator;
  const source = { getRun: () => current, getInteraction: (_owner: string,id: string) => interactions.find(i=>i.id===id) ?? null,
    listEvents: (_owner: string,_run: string,after = -1,limit = 256) => history.filter(e=>e.seq>after).slice(0,limit) };
  return { events, source, control, calls, session: new AgentRunChatSession('chat', current, source, events, control) };
}
async function collect(session: AgentRunChatSession) { const out: NormalizedEvent[] = []; for await (const event of session.send('ignored')) out.push(event); return out; }

test('eventFor round-trips every kind it stores, including complete usage and runtime error details', () => {
  const events: NormalizedEvent[] = [
    { kind: 'chunk', text: 'answer' }, { kind: 'thought', text: 'thinking' },
    { kind: 'plan', entries: [{ content: 'Read code', status: 'in_progress', priority: 'medium' }] },
    { kind: 'tool_call', toolCallId: 'tool', title: 'Read', status: 'in_progress', inputJson: '{"path":"a"}' },
    { kind: 'tool_call_update', toolCallId: 'tool', title: 'Read', status: 'completed', output: 'stored truncated output' },
    { kind: 'usage_summary', inputTokens: 1, outputTokens: 2, turnTokens: { inputTokens: 10, outputTokens: 20 } },
    { kind: 'permission_request', requestId: 3, toolCallId: 'tool', title: 'Write', options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }] },
    { kind: 'user_input_request', requestId: 4, questions: [{ question: 'Which file?', options: [], multiSelect: false }] },
    { kind: 'runtime_error', error: 'Unavailable', code: 'capacity', retryable: true },
  ];
  for (const event of events) {
    const encoded = eventFor(event); assert.ok(encoded, event.kind);
    assert.deepEqual(normalizedRunEvent(encoded), event);
  }
  assert.equal(eventFor({ kind: 'turn_end' }), null);
});

test('subscribes before paged reads and deduplicates the overlap with live delivery', async () => {
  const current = run(AgentRunStatus.Completed);
  const history = Array.from({length:700},(_,i)=>stored(i,E.Assistant,{text:String(i)+','}));
  const f = fixture(current,history);
  const original=f.source.listEvents; let pages=0;
  f.source.listEvents=(...args)=>{ pages++; if(pages===1) f.events.publishCommitted(history[600]); return original(...args); };
  const out=await collect(f.session);
  assert.ok(pages>=3);
  assert.equal(out.filter(e=>e.kind==='chunk').map(e=>e.text).join(''),history.map(e=>(e.payload as {text:string}).text).join(''));
  assert.deepEqual(out.at(-1),{kind:'turn_end',stopReason:'end_turn'});
});

test('replays 5,000 stored text events without starving timers or emitting 5,000 frames', async t => {
  const f=fixture(run(AgentRunStatus.Completed),Array.from({length:5000},(_,i)=>stored(i,E.Assistant,{text:'x'})));
  let yielded=false; void tick().then(()=>{yielded=true;});
  const start=performance.now(); const output=await collect(f.session); const elapsed=performance.now()-start;
  t.diagnostic(`5,000 events: ${elapsed.toFixed(1)} ms, ${output.length} output frames`);
  assert.ok(yielded); assert.ok(output.length<30);
  assert.equal(output.filter(e=>e.kind==='chunk').map(e=>e.text).join('').length,5000);
});

test('live messages, Stop and detaching reach only their intended owner', async () => {
  const current=run(); const f=fixture(current,[]); const iterator=f.session.send('ignored');
  const next=iterator.next(); await tick();
  assert.equal((await f.session.steer('keep going')).accepted,true);
  assert.equal(f.calls[0][1],'owner'); assert.equal(f.calls[0][2],'run');
  assert.equal(f.calls[0].at(-1),false,'typed text cannot approve a permission');
  f.events.publishCommitted(stored(0,E.Assistant,{text:'live'}));
  assert.deepEqual((await next).value,{kind:'chunk',text:'live'});
  await f.session.cancel(); assert.equal(f.calls[1][0],'cancel');
  f.session.detach(); assert.equal((await iterator.next()).done,true);
  assert.equal((await f.session.steer('too late')).accepted,false);
  assert.equal(f.calls.filter(c=>c[0]==='cancel').length,1);
});

for (const kind of ['permission','user_input'] as const) {
  test(`${kind}: forwards answers and resolves a card when another surface answers`,async()=>{
    const current=run();
    const request: JsonValue=kind==='permission'
      ? { kind:'permission_request',requestId:7,toolCallId:'t',title:'Read',options:[{optionId:'allow_once',name:'Allow',kind:'allow_once'}] }
      : { kind:'user_input_request',requestId:7,questions:[{question:'Which?',options:[]}] };
    const interaction={version:1,id:'interaction',runId:'run',attemptId:'attempt',kind,status:'pending',request,response:null,createdAt:1,resolvedAt:null} as AgentRunInteractionDtoV1;
    const f=fixture(current,[stored(0,E.InteractionRequested,{kind,request}),stored(1,E.InteractionRequested,{kind,interactionId:'interaction'})],[interaction]);
    const iterator=f.session.send(''); const first=(await iterator.next()).value;
    assert.equal(first?.kind,kind==='permission'?'permission_request':'user_input_request');
    if(kind==='permission') f.session.respondToPermission(1,'allow_once');
    else f.session.respondToUserInput(1,[{question:'Which?',answer:'A'}]);
    assert.equal(f.calls[0][0],'answer'); assert.equal(f.calls[0][3],'interaction');
    const next=iterator.next(); await tick(); interaction.status='resolved';
    interaction.response=kind==='permission'?{text:'allow_once'}:{answers:[{question:'Which?',answer:'B'}]};
    f.events.publishCommitted(stored(2,E.InteractionResolved,{interactionId:'interaction',status:'resolved'}));
    assert.equal((await next).value?.kind,kind==='permission'?'permission_resolved':'user_input_resolved');
    f.session.detach(); await iterator.next();
  });
}

test('delegated permissions stay in the coordinator denial path and never show an unanswerable card',async()=>{
  const current=run(AgentRunStatus.Completed); current.invocationMode=AgentRunInvocationMode.Delegated; current.parentNodeId='parent';
  const interaction={id:'i',runId:'run',kind:'permission',request:{kind:'permission_request',requestId:1,options:[]}} as unknown as AgentRunInteractionDtoV1;
  const f=fixture(current,[stored(0,E.InteractionRequested,{interactionId:'i',kind:'permission'})],[interaction]);
  assert.deepEqual(await collect(f.session),[{kind:'turn_end',stopReason:'end_turn'}]); assert.deepEqual(f.calls,[]);
});

test('attempt errors can be followed by success; usage belongs only to the Run',async()=>{
  const f=fixture(run(AgentRunStatus.Completed),[stored(0,E.ToolCallUpdate,{runtimeError:'retrying'}),stored(1,E.Usage,{inputTokens:100,outputTokens:20}),stored(2,E.Assistant,{text:'Recovered'})]);
  assert.deepEqual(await collect(f.session),[{kind:'chunk',text:'Recovered'},{kind:'turn_end',stopReason:'end_turn'}]);
});
for(const status of ['failed','blocked','cancelled'] as const) {
  test(`${status} has the ordinary error or cancellation outcome`,async()=>{
    const current=run(status==='failed'?AgentRunStatus.Failed:AgentRunStatus.Completed);
    current.resultBundle={status,handoff:{conclusion:'Partial work',unresolvedIssues:'The Run timed out.'}} as AgentRunDtoV1['resultBundle'];
    const f=fixture(current,[]);
    if(status==='cancelled') assert.deepEqual((await collect(f.session)).at(-1),{kind:'turn_end',stopReason:'cancelled'});
    else await assert.rejects(collect(f.session),/The Run timed out/);
  });
}


test('tool handles reused by different attempts remain separate in the chat', async () => {
  const first = stored(0, E.ToolCall, { kind: 'tool_call', toolCallId: 'call-1', title: 'First', status: 'completed' });
  const second = { ...stored(1, E.ToolCall, { kind: 'tool_call', toolCallId: 'call-1', title: 'Second', status: 'completed' }), attemptId: 'retry' };
  const output = await collect(fixture(run(AgentRunStatus.Completed), [first, second]).session);
  assert.deepEqual(output.flatMap(event => event.kind === 'tool_call' ? [event.toolCallId] : []), ['attempt:call-1', 'retry:call-1']);
});


test('expired activity is named while the retained result remains readable', async () => {
  const current = run(AgentRunStatus.Completed);
  current.eventsClearedAt = 100;
  current.resultBundle = { status: 'completed', handoff: { conclusion: 'Saved result' } } as AgentRunDtoV1['resultBundle'];
  const output = await collect(fixture(current, []).session);
  assert.deepEqual(output, [
    { kind: 'chunk', text: 'Earlier activity is no longer retained.\n\n' },
    { kind: 'chunk', text: 'Saved result' },
    { kind: 'turn_end', stopReason: 'end_turn' },
  ]);
});
