import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { compileAnswerUi } from '../../lib/answerUi/compile';
import { answerUiProgram } from '../../lib/answerUi/sandboxBridge';
import { CodeIcon } from '../terminal/icons';
import { AnswerUiView, type AnswerUiSend } from './AnswerUiView';
import { useAnswerUiProgramKey } from './answerUiScope';
import { AnswerUiPending } from './AnswerUiPending';

export interface AnswerUiBlockProps {
  source: string;
  /** The fence is still being written: compile what has arrived and keep the state when more comes. */
  streaming: boolean;
  /** The fence's character offset in the Markdown rendered (hast position). */
  offset?: number;
  /** The plain code block, shown when the program cannot draw and on request. */
  fallback: React.ReactNode;
}

/**
 * A ```ui fence drawn as its interface: compiled here, run in the sandbox
 * frame (sandboxBridge), and drawn with Michi's components (AnswerUiView).
 * Until it draws, a placeholder holds its place; a program that never draws
 * stays its code.
 */
export default function AnswerUiBlock({ source, streaming, offset, fallback }: AnswerUiBlockProps) {
  const key = useAnswerUiProgramKey(offset, source);
  const program = useMemo(() => answerUiProgram(key), [key]);
  const snap = useSyncExternalStore(program.subscribe, program.snapshot, program.snapshot);
  const compiled = useMemo(() => compileAnswerUi(source, { final: !streaming }), [source, streaming]);
  const [showCode, setShowCode] = useState(false);

  useEffect(() => {
    if (!compiled.error) program.run(compiled.code, streaming);
  }, [program, compiled, streaming]);

  const send = useCallback<AnswerUiSend>((handler, args) => program.event(handler, args), [program]);

  const nodes = snap.nodes ?? [];
  const drawn = nodes.length > 0;
  const failed = !!compiled.error || snap.status === 'error';
  if (!drawn && failed && !streaming) return <>{fallback}</>;

  return (
    <div className="michi-answer-ui" data-michi-answer-ui data-streaming={streaming || undefined} data-show-code={(showCode && drawn) || undefined}>
      {drawn && (
        <div className="michi-code-actions">
          <button type="button" className="michi-code-copy" aria-pressed={showCode}
            aria-label={showCode ? 'Show interface' : 'Show code'} title={showCode ? 'Show interface' : 'Show code'}
            onClick={() => setShowCode((v) => !v)}>
            <CodeIcon size="lg" aria-hidden="true" />
          </button>
        </div>
      )}
      {showCode && drawn
        ? fallback
        : drawn
          ? <AnswerUiView nodes={nodes} send={send} settled={snap.settled} program={program} />
          : <AnswerUiPending />}
      {drawn && failed && !streaming && (
        <p className="michi-answer-ui__note" role="status">{compiled.error ?? snap.error}</p>
      )}
    </div>
  );
}
