import type { MichiDatabase, MichiDbColumn, MichiDbView, MichiDbViewConfig } from 'michi-shared';
import { isTaskDb, TASK_COLUMN } from 'michi-shared';
import { michiOneLine } from '../michiPlainText';
import { applyView as applySharedView, isAgentOneLiner, type ConversationLookup } from '../../../../../../shared/src/database/viewModel';

// The calculations live in the browser-safe shared model. Michi keeps its
// one-line summary presentation rule at this adapter boundary.
export * from '../../../../../../shared/src/database/viewModel';

export function applyView(
  db: Pick<MichiDatabase, 'columns' | 'rows'> & Partial<Pick<MichiDatabase, 'id' | 'kind'>>,
  config: MichiDbViewConfig,
  extra: { conversation?: ConversationLookup } = {},
) {
  return applySharedView(db, config, {
    isOneLiner: (identity, column) => isAgentOneLiner(identity, column),
    oneLineText: michiOneLine,
    ...extra,
  });
}

/**
 * The group a view draws as its heading alone until it is opened: Done on a
 * task database's board, where most tasks end up (owner 2026-12-14). The
 * board's narrow form, a table, folds the same group.
 */
export function foldedGroupKey(
  db: Pick<MichiDatabase, 'role'>,
  view: Pick<MichiDbView, 'type'>,
  groupColumn: Pick<MichiDbColumn, 'id'> | undefined,
): string | undefined {
  return isTaskDb(db) && view.type === 'board' && groupColumn?.id === TASK_COLUMN.status ? 'done' : undefined;
}
