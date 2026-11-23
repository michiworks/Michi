import type { Project } from '../state/chatTypes';
import { isLocalProject } from '../config/backendConnections';
import { getElectron } from '../lib/electronBridge';
import { hostPathFor } from '../lib/workspaceFilePath';
import { downloadArtifactFile } from './api/artifacts';
import { confirmDialog } from '../components/ui/ConfirmDialog';

/** Handle a user click on a file without a Pane viewer. */
export async function openUnpreviewableFile(path: string, project: Pick<Project, 'id' | 'cwd' | 'backendConnectionId'>): Promise<void> {
  const openPath = getElectron()?.openPath;
  const localPath = isLocalProject(project) ? hostPathFor(path, { cwd: project.cwd }) : null;
  if (!localPath || !openPath) return downloadArtifactFile(project.id, path);
  if (/\.(?:exe|com|app|command|desktop|appimage|scr|lnk|url|jar|vbs|wsf)$/i.test(path)) {
    const confirmed = await confirmDialog({ title: 'Open with the system?', message: localPath, confirmLabel: 'Open', cancelLabel: 'Cancel' });
    if (!confirmed) return;
  }
  const result = await openPath(localPath);
  if (!result.ok) throw new Error(result.error || 'Could not open file');
}
