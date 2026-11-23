import type { CompanionRememberedChoice } from 'michi-shared';
import { deleteMemory } from '../../services/api/memories';
import { recordUndo } from '../undoStack';
import { scheduleCompanionRefresh } from './companionStore';

/** Undo the remembered choice without reviving the proposal or erasing a later decision. */
export function rememberChoiceUndo(choice: CompanionRememberedChoice): void {
  recordUndo({ label: choice.until ? `Remembered until ${new Date(choice.until).toLocaleDateString()}` : 'Grouping preference remembered', toast: true,
    undo: async () => { await deleteMemory(choice.id, choice.version); scheduleCompanionRefresh(); } });
}
