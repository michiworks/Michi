import type { CSSProperties } from 'react';
import { ChevronRightIcon } from '../../icons';
import { BotFace } from './BotFace';
import { NODE_Y, roomGraph, type RoomPiece, type RoomRow } from './taskRoomGraph';
import { StepRow, type TaskStepsProps } from './TaskSteps';
import { botOf, type WorkView } from './taskStepsView';
import { WorkGlyph } from './WorkGlyph';
import './TaskRoom.css';

/** One line a Bot said to another in this task: a question or a handover (rule C3). */
export interface RoomMessage {
  id: string;
  /** Bot ids. `to` is null for a reply: it goes back to whoever spoke before. */
  from: string;
  to: string | null;
  text: string;
}

/**
 * The steps of a task several Bots work on (rule C1): a column per Bot, a row
 * per step, a line from each step to the one that waits for it. The rows are
 * TaskSteps' own, in the same order; the drawing is for the eye only.
 */
export function TaskRoom({ view, taskId, rows, changed, messages = [] }: TaskStepsProps & { messages?: readonly RoomMessage[] }) {
  const graph = roomGraph(view.tasks, taskId);
  return (
    <div className="task-room" style={{ '--gutter': `${graph.width}px` } as CSSProperties}>
      <div className="task-room__bots">
        <span className="task-room__gutter" aria-hidden="true">
          {graph.bots.map(({ id, x }) => <span key={id} className="task-room__node" style={{ left: x }}><Face view={view} id={id} size={26} /></span>)}
        </span>
        <span className="task-room__names">
          {graph.bots.map(({ id }, i) => <span key={id}>{botOf(view.bots, id).name}{i === 0 && ' leads'}</span>)}
        </span>
      </div>
      <ol className="task-steps" aria-label="Steps">
        {graph.rows.map((row) => (
          <StepRow key={row.step.id} view={view} step={row.step} changed={!!changed?.has(row.step.id)} owner={botOf(view.bots, row.step.botId).name}
            gutter={<Gutter view={view} row={row} width={graph.width} />} {...rows(row.step.id)} />
        ))}
      </ol>
      {messages.length > 0 && (
        <ul className="task-room__talk" aria-label="Between the Bots">
          {messages.map((message) => (
            <li key={message.id}>
              <span className="task-room__who" aria-hidden="true">
                <Face view={view} id={message.from} size={24} />
                {message.to && <><ChevronRightIcon size="sm" /><Face view={view} id={message.to} size={24} /></>}
              </span>
              <span className="task-room__said">
                <span className="sr-only">{botOf(view.bots, message.from).name}{message.to && ` to ${botOf(view.bots, message.to).name}`}: </span>
                {message.text}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Face({ view, id, size, mood }: { view: WorkView; id: string; size: number; mood?: 'working' }) {
  const { seed, hue, builtin } = botOf(view.bots, id);
  return <BotFace seed={seed} hue={hue} builtin={builtin} size={size} mood={mood} />;
}

function Gutter({ view, row, width }: { view: WorkView; row: RoomRow; width: number }) {
  // The lines still ahead go under the ones already passed.
  const pieces = [...row.pieces].sort((a, b) => Number(a.passed) - Number(b.passed));
  return (
    <span className="task-room__gutter" aria-hidden="true">
      <svg className="task-room__lines" width={width} height="100%">
        {pieces.map((piece, i) => <Piece key={i} piece={piece} />)}
      </svg>
      <span className="task-room__node" data-state={row.step.state} style={{ left: row.x }}>
        {row.step.state === 'working' ? <Face view={view} id={row.step.botId} size={24} mood="working" /> : <WorkGlyph state={row.step.state} />}
      </span>
    </span>
  );
}

function Piece({ piece }: { piece: RoomPiece }) {
  const passed = piece.passed || undefined;
  if (piece.kind === 'bend') {
    return <path data-passed={passed} d={`M${piece.top} 0C${piece.top} ${NODE_Y * 0.7} ${piece.node} ${NODE_Y * 0.2} ${piece.node} ${NODE_Y}`} />;
  }
  return <line data-passed={passed} x1={piece.x} x2={piece.x} y1={piece.part === 'below' ? NODE_Y : 0} y2={piece.part === 'above' ? NODE_Y : '100%'} />;
}
