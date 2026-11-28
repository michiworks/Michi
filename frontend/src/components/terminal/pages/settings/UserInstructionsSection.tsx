import { useState } from 'react';
import { USER_INSTRUCTIONS_MAX_LENGTH } from 'michi-shared';
import { backendApiBase, isLocalConnectionId } from '../../../../config/backendConnections';
import { savePrefsOn } from '../../../../services/api/prefs';
import { usePrefs } from '../../../../state/prefs';
import { useBackendConnections } from '../../../../state/useBackendConnections';
import { LongTextSetting } from './LongTextSetting';

/**
 * Settings › Runtime & model › Chats › Your instructions: how the user wants agents
 * to work with them. Every machine keeps its own copy (a server pref its
 * chats read when they start), so Save writes this machine's and then each
 * connected machine's, and names the machines that did not take it. A
 * machine that syncs settings with this one gets them through the sync.
 */
export function UserInstructionsRow() {
  const { prefs, saveServerText } = usePrefs();
  const remotes = useBackendConnections().filter((connection) => !isLocalConnectionId(connection.id) && !connection.syncSettings);
  const [error, setError] = useState<string | null>(null);

  const save = async (text: string): Promise<string | null> => {
    setError(null);
    const stored = text.trim();
    const write = await saveServerText('userInstructions', stored);
    // Changed elsewhere since this window read them: the editor shows that, and Save again replaces them.
    if (write === 'changed') return null;
    if (write === 'failed') {
      setError('Couldn’t save your instructions.');
      return null;
    }
    const missed = (await Promise.all(remotes.map(async (connection) => (
      await savePrefsOn(backendApiBase(connection.id), { userInstructions: stored }) ? null : connection.name
    )))).filter((name): name is string => name !== null);
    if (missed.length > 0) setError(`Saved on this machine, not on ${missed.join(', ')}. Save again once it’s reachable.`);
    return stored;
  };

  return (
    <LongTextSetting label="Your instructions"
      tip="How agents should work with you. Every new chat follows them, on every runtime; open chats keep the ones they started with."
      value={prefs.userInstructions} maxLength={USER_INSTRUCTIONS_MAX_LENGTH}
      placeholder="For example: Reply in Chinese. Lead with the conclusion. Ask before changing more than one file."
      changedNote="Your instructions changed in another window. Save replaces them with your text."
      onSave={save} error={error} />
  );
}
