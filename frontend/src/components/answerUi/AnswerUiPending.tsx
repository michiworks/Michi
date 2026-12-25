import '../ui/Loading.css';
import './AnswerUiPending.css';

/**
 * What a ```ui block shows until its program draws: an interface's outline
 * (a label, a control, a few rows) on the skeleton bars (ST-14), never its
 * code. MarkdownContent shows it while the block's module loads and
 * AnswerUiBlock while the program has drawn nothing yet, so the one hands
 * over to the other without a change.
 */
export function AnswerUiPending() {
  return (
    <div className="ui-skeleton aui-pending" role="status" aria-label="Drawing interface" aria-busy="true">
      <span className="ui-skeleton__bar aui-pending__label" aria-hidden="true" />
      <span className="aui-pending__control" aria-hidden="true">
        <span className="ui-skeleton__bar aui-pending__track" />
        <span className="ui-skeleton__bar aui-pending__value" />
      </span>
      <span className="ui-skeleton__bar aui-pending__row" aria-hidden="true" />
      <span className="ui-skeleton__bar aui-pending__row" aria-hidden="true" />
      <span className="ui-skeleton__bar aui-pending__row aui-pending__row--short" aria-hidden="true" />
    </div>
  );
}
