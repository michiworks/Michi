import { createGitRunner, type ReviewLog, type ReviewReadStore } from 'michi-review';
import { log, type Stage } from '../logger';
import { latestReviewRead, saveReviewRead } from './read/repository';

/** The engine logs under `mcp` and `scheduler`, both stages of Michi's log. */
export const reviewLog: ReviewLog = (level, scope, message, fields) => log[level](scope as Stage, message, fields);

/** Michi's reads in data.db. */
export const reviewReadStore: ReviewReadStore = { save: saveReviewRead, latest: latestReviewRead };

/** git for the local review sources, with Michi's environment. */
export const reviewGit = createGitRunner(process.env);
