/**
 * One read of a change: the finder writes findings and a brief draft, code
 * drops every finding whose quoted line is not in the diff, the verifier
 * checks the rest without seeing the finder's reasoning, and code settles
 * severity, confidence, the cap, the brief's sources, the reading order and
 * what became of earlier threads. The verdict is not part of the read: the
 * Overview computes it from the findings (computeReviewVerdict).
 */

import { reviewSourceKey, type ReviewRead } from 'michi-shared';
import { parseFinderAnswer, parseVerifierAnswer, type FinderAnswer, type VerifierVerdict } from './answers';
import { anchorFindings, capFindings, questionsOf, settleBrief, settleFindings, withoutRaised } from './checks';
import { hashDiffs } from './diffText';
import { FINDER_SCHEMA, FINDER_SYSTEM, finderPrompt, VERIFIER_SCHEMA, VERIFIER_SYSTEM, verifierPrompt, type VerifierClaim } from './prompts';
import { priorFeedback } from './prior';
import { ReviewReadAnswerError, type ReviewModelCall, type ReviewReadInput, type ReviewReadModel } from './types';

export interface ReviewReadRunOptions {
  signal: AbortSignal;
  now?: () => number;
}

/** What a read dropped on the way, for the log. */
export interface ReviewReadTrace {
  malformed: number;
  unanchored: number;
  refuted: number;
  alreadyRaised: number;
  overCap: number;
  verifierFailed: boolean;
}

async function ask<T>(model: ReviewReadModel, call: Omit<ReviewModelCall, 'prompt'> & { prompt: string }, parse: (value: unknown) => T): Promise<{ value: T; model: string | null }> {
  const first = await model.complete(call);
  try {
    return { value: parse(first.value), model: first.model };
  } catch (error) {
    if (!(error instanceof ReviewReadAnswerError)) throw error;
    call.signal.throwIfAborted();
    // One repair: the same question with what was wrong.
    const again = await model.complete({ ...call, prompt: `${call.prompt}\n\nYour previous answer was not valid: ${error.problems.slice(0, 8).join('; ')}. Reply with the corrected JSON object only.` });
    return { value: parse(again.value), model: again.model ?? first.model };
  }
}

export async function runReviewRead(input: ReviewReadInput, model: ReviewReadModel, options: ReviewReadRunOptions): Promise<{ read: ReviewRead; trace: ReviewReadTrace }> {
  const now = options.now ?? Date.now;
  const { signal } = options;
  const finder = finderPrompt(input);
  const found = await ask<FinderAnswer>(model, { stage: 'finder', system: FINDER_SYSTEM, prompt: finder.prompt, schema: FINDER_SCHEMA, signal }, parseFinderAnswer);
  signal.throwIfAborted();
  const answer = found.value;

  const anchored = anchorFindings(answer.findings, input.diffs, input.source);
  let verdicts = new Map<number, VerifierVerdict>();
  let verifierFailed = false;
  if (anchored.kept.length) {
    const claims: VerifierClaim[] = anchored.kept.map((entry, index) => ({
      index,
      path: entry.anchor.path,
      side: entry.anchor.side,
      line: entry.anchor.startLine,
      quote: entry.anchor.lineText,
      claim: entry.raw.title,
      input: entry.raw.input,
      result: entry.raw.result,
      severity: entry.raw.severity,
    }));
    try {
      verdicts = (await ask(model, { stage: 'verifier', system: VERIFIER_SYSTEM, prompt: verifierPrompt(input, claims), schema: VERIFIER_SCHEMA, signal },
        (value) => parseVerifierAnswer(value, claims.length))).value;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ReviewReadAnswerError)) throw error;
      // Unchecked findings stay likely, so none can hold the change back.
      verifierFailed = true;
    }
    signal.throwIfAborted();
  }

  const settled = settleFindings(anchored.kept, verdicts, input.diffs);
  const fresh = withoutRaised(settled.findings, input.source.threads);
  const findings = capFindings(fresh);
  const paths = new Set(input.diffs.map((diff) => diff.path));
  const brief = settleBrief(answer, {
    sources: finder.sources, source: input.source, diffs: input.diffs, findingIds: settled.byIndex, findings, omitted: finder.omitted,
  });
  if (verifierFailed) brief.notChecked = [...brief.notChecked, 'Second check of the findings'].slice(0, 12);

  const ref = input.source.ref;
  const labels = new Map(answer.priorLabels.map((entry) => [entry.threadId.replace(/^thread:/, ''), entry.label]));
  const prior = priorFeedback(input.source, input.interdiffs, labels);
  const questions = questionsOf(answer, paths);
  const read: ReviewRead = {
    sourceKey: reviewSourceKey(ref),
    ...(ref.kind === 'cr' ? { revision: ref.pair.to } : {}),
    createdAt: now(),
    brief,
    findings,
    ...(prior.length ? { priorFeedback: prior } : {}),
    ...(questions.length ? { questions } : {}),
    mode: input.mode ?? 'full',
    ...(input.mode === 'interdiff' && input.fromRevision !== undefined ? { fromRevision: input.fromRevision } : {}),
    diffHash: hashDiffs(input.diffs),
    ...(found.model ? { model: found.model } : {}),
  };
  return {
    read,
    trace: {
      malformed: answer.malformed,
      unanchored: anchored.dropped,
      refuted: settled.refuted,
      alreadyRaised: settled.findings.length - fresh.length,
      overCap: fresh.length - findings.length,
      verifierFailed,
    },
  };
}
