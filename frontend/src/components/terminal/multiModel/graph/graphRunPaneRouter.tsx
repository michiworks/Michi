import React from 'react';
import { WorkflowRunPane } from '../../workflows/WorkflowRunPane';
import { GraphRunPane } from './GraphRunPane';
import { graphViewOf } from './graphPresentation';

/**
 * The workflow-run pane by the run's view: a workflow plan's run is its
 * timeline and progress (GraphRunPane), any other run WorkflowRunPane.
 * The Dashboard loads it lazily.
 */
export function WorkflowRunPaneRouter(props: React.ComponentProps<typeof WorkflowRunPane>) {
  return graphViewOf(props.run) ? <GraphRunPane {...props} /> : <WorkflowRunPane {...props} />;
}
