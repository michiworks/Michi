import React from 'react';
import { toast } from 'sonner';
import { getElectron } from '../../../lib/electronBridge';
import type { Project } from '../../../state/chatTypes';

/** The row menu's Change folder…: picks a folder in the desktop app and binds the workspace to it. */
export function useChangeWorkspaceFolder(projects: Project[], setProjectCwd: (projectId: string, path: string) => void) {
  return React.useCallback(async (projectId: string) => {
    if (projects.find((project) => project.id === projectId)?.backendConnectionId) {
      toast.info('Remote workspace paths are edited as server paths from Workspace Manage.');
      return;
    }
    const electron = getElectron();
    if (!electron) {
      toast.info('Linking a local folder requires the desktop app.');
      return;
    }
    try {
      const result = await electron.chooseFolder();
      if (result.canceled || !result.path) return;
      setProjectCwd(projectId, result.path);
      toast.success('Workspace folder updated');
    } catch (error) {
      toast.error(`Couldn’t update folder: ${(error as Error).message}`);
    }
  }, [projects, setProjectCwd]);
}
