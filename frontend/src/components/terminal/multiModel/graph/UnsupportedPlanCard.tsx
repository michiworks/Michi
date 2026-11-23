import { ForkIcon } from '../../icons';
import '../MultiModelRunCard.css';

/** A workflow plan of a version this build cannot render: one line in place of its card. */
export function UnsupportedPlanCard({ title }: { title: string }) {
  return (
    <article className="mm-card is-compact" data-testid="multi-model-card-unsupported" aria-label={`Workflow ${title}, needs a newer Michi`}>
      <span className="eb"><span className="ic"><ForkIcon /></span>Workflow</span>
      <span className="msg">Update Michi to view this workflow</span>
    </article>
  );
}
