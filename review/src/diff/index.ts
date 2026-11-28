/**
 * The browser-safe diff logic the Review pane draws with: a file diff's rows (folds, split pairs, the
 * scope a fold sits in), the word-level highlight within a changed line, and a unified diff's text read
 * into the review contract's file diffs. It imports nothing but itself and michi-shared's types.
 */

export {
  anchorKeysOf, buildDiffRows, prepareDiffLines, splitPairs,
  type DiffAnchorKey, type DiffLineModel, type DiffRow, type SplitPair,
} from './diffRows';
export { foldSegments, planIntraLine, type FoldPiece, type IntraLinePlan, type Seg } from './intraline';
export { diffTextToReviewFileDiff } from './parseUnifiedDiff';
