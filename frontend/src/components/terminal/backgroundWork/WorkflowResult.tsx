import { useMemo, useState } from 'react';
import { workflowReportKey, type WorkflowRunDtoV1 } from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { readResultValue } from './resultValue';
import { ResultValueView } from './ResultValueView';
import { CUT_NOTE, jsonResult } from './workflowText';

/** Past this many characters a result is cut, with Show full result. */
const LONG_RESULT = 700;

/** A run's result: its report where it has one, else laid out by its shape, or the JSON itself. */
export function WorkflowResult({ run }: { run: Pick<WorkflowRunDtoV1, 'result' | 'partial'> }) {
  const { result } = run;
  const [full, setFull] = useState(false);
  const [asJson, setAsJson] = useState(false);
  const value = useMemo(() => readResultValue(result), [result]);
  const json = useMemo(() => jsonResult(result), [result]);
  // A result with a report shows the report alone; the work behind it is under JSON.
  const report = useMemo(() => {
    const key = workflowReportKey(value?.value);
    return key === undefined ? undefined : String((value!.value as Record<string, unknown>)[key]);
  }, [value]);
  if (!result) return null;
  const long = ((report !== undefined && !asJson ? report : result).length) > LONG_RESULT;
  return (
    <section className="bgw-result" aria-label="Result">
      <div data-testid="workflow-result" className="bgw-result__text" data-cut={(long && !full) || undefined}>
        {value && !asJson
          ? report !== undefined
            ? <MarkdownContent text={report} className="bgw-prose" />
            : <ResultValueView result={value} cutNote={CUT_NOTE.run} preview={run.partial} />
          : json !== undefined
            ? <pre className="bgw-output">{json}</pre>
            : <MarkdownContent text={result} className="bgw-prose" />}
      </div>
      {(long || value) && (
        <div className="bgw-result__acts">
          {long && <button type="button" className="bgw-link" onClick={() => setFull((shown) => !shown)}>{full ? 'Show less' : 'Show full result'}</button>}
          {value && <button type="button" className="bgw-link" aria-pressed={asJson} onClick={() => setAsJson((shown) => !shown)}>JSON</button>}
        </div>
      )}
    </section>
  );
}
