import React from 'react';
import { runtimeShortLabel } from 'michi-shared';
import { runtimeGlyph } from '../multiModel/multiModelPresentation';
import './workflowScript.css';

/**
 * Which runtime runs a script workflow's step (U1): a dot in the runtime's
 * colour (the multi-model cards' glyph colours) before the row, the "❯" line
 * and the footer. Decorative: the words beside it name the model.
 */

/** A runtime's short name ("Claude", "Codex"), else its id. */
export function runtimeName(runtimeId: string): string {
  return runtimeShortLabel(runtimeId) ?? runtimeId;
}

export function RuntimeDot({ runtimeId }: { runtimeId: string }) {
  const color = runtimeGlyph(runtimeId, runtimeName(runtimeId)).color;
  return <span aria-hidden className="wf-rt-dot" style={{ '--wf-rt': color } as React.CSSProperties} />;
}

/** The runtimes a run uses, each a dot and its name: "● Claude ● Codex". */
export function RuntimeNames({ runtimes }: { runtimes: readonly string[] }) {
  return (
    <span className="wf-rt-names" data-testid="workflow-runtimes">
      {runtimes.map((runtimeId) => (
        <span key={runtimeId} className="wf-rt-name"><RuntimeDot runtimeId={runtimeId} />{runtimeName(runtimeId)}</span>
      ))}
    </span>
  );
}
