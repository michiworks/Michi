import express from 'express';
import { SETTINGS_SYNC_PATH, type ServerPrefKey, type SharedPrefsFile } from 'michi-shared';
import { isPhoneRequest } from '../services/accessLog';
import { applyChangedPrefs } from '../services/prefsApply';
import { readSettingsPrefs } from '../services/prefsConfig';
import { exportSharedPrefs, importSharedPrefs } from '../services/prefsSync';
import { isAcceptableSharedPrefsFile } from '../services/settingsSyncer';
import { jsonConfigErrorResponse } from './jsonConfigErrorResponse';

export interface SettingsSyncRouteDeps {
  exportSharedPrefs: () => SharedPrefsFile;
  importSharedPrefs: (file: SharedPrefsFile) => ServerPrefKey[];
  applyChangedPrefs: (keys: readonly ServerPrefKey[]) => Promise<void>;
}

function sendError(res: express.Response, error: unknown): void {
  const mapped = jsonConfigErrorResponse(error);
  res.status(mapped?.status ?? 500).json(mapped?.body ?? { error: (error as Error).message });
}

/**
 * GET and PUT /settings-sync (docs/features/settings-sync.md): the backend of
 * a machine that syncs settings with this one reads this machine's shared
 * prefs, and sends its own to merge here. They sit behind the same /api
 * guards as /prefs: the remote-access bearer token on a remote backend, the
 * local origin and host guards on a desktop. Machines exchange them, so a
 * phone is refused; cloud has no machine's settings to share.
 */
export function setupSettingsSyncRoutes(deps: Partial<SettingsSyncRouteDeps> = {}): express.Router {
  const { exportSharedPrefs: exportFile, importSharedPrefs: importFile, applyChangedPrefs: apply }: SettingsSyncRouteDeps = {
    // readSettingsPrefs first: an installation whose prefs are still only in SQLite moves them to config.json.
    exportSharedPrefs: () => { readSettingsPrefs(); return exportSharedPrefs(); },
    importSharedPrefs: (file) => { readSettingsPrefs(); return importSharedPrefs(file); },
    applyChangedPrefs, ...deps,
  };
  const router = express.Router();

  router.use(SETTINGS_SYNC_PATH, (req, res, next) => {
    if (process.env.MICHI_CLOUD === '1') { res.status(404).json({ error: 'Not found' }); return; }
    if (isPhoneRequest(req.headers)) { res.status(403).json({ error: 'Settings sync runs between machines' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get(SETTINGS_SYNC_PATH, (_req, res) => {
    try { res.json(exportFile()); } catch (error) { sendError(res, error); }
  });

  router.put(SETTINGS_SYNC_PATH, async (req, res) => {
    if (!isAcceptableSharedPrefsFile(req.body)) {
      res.status(400).json({ error: 'Expected a settings file' });
      return;
    }
    try {
      const keys = importFile(req.body);
      if (keys.length > 0) await apply(keys);
      res.json(exportFile());
    } catch (error) { sendError(res, error); }
  });

  return router;
}
