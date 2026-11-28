import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { isRegisteredLiveSession, ParentSessionBusyError, SessionChangedError, startUnderRestoreLock } from '../src/agents/requestedTurnStart';
import { NativeResumeFailedError } from '../src/services/nativeResume';
import { clearAllSessions, dropSession, registerSession } from '../src/agents/sessionRegistry';
import type { AgentSession } from '../src/agents/types';

const session = (id: string) => ({ id, runtimeId: 'kiro', getHistory: () => [], getPendingAssistant: () => undefined, send: () => { throw new Error('unused'); }, cancel: () => {} }) as unknown as AgentSession;
afterEach(() => clearAllSessions());

test('releases the restore lock after starting, and turns a synchronous throw into a rejection', async () => {
  let released = 0;
  assert.equal(await startUnderRestoreLock(() => { released++; }, session('a'), () => true, async () => 'started'), 'started');
  assert.equal(released, 1);
  await assert.rejects(startUnderRestoreLock(() => { released++; }, session('a'), undefined, () => { throw new Error('boom'); }), /boom/);
  assert.equal(released, 2);
});

test('starts nothing on a session that is no longer the live one', async () => {
  const opened = session('chat');
  registerSession(opened, null);
  assert.equal(isRegisteredLiveSession(opened), true);
  let starts = 0;
  const start = async () => { starts++; };

  dropSession('chat');
  assert.equal(isRegisteredLiveSession(opened), false);
  await assert.rejects(startUnderRestoreLock(() => {}, opened, isRegisteredLiveSession, start), SessionChangedError);

  registerSession(session('chat'), null);
  await assert.rejects(startUnderRestoreLock(() => {}, opened, isRegisteredLiveSession, start), SessionChangedError);
  assert.equal(starts, 0);
});

test('a busy parent is still a failed restore to its routes, with the same cause', () => {
  const error = new ParentSessionBusyError();
  assert.ok(error instanceof NativeResumeFailedError);
  assert.equal(error.name, 'ParentSessionBusyError');
  assert.equal((error.cause as Error).message, 'Cannot reload an active parent turn');
  assert.equal(new SessionChangedError() instanceof NativeResumeFailedError, false, 'a changed session is not busy');
});
