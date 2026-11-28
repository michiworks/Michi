import express from 'express';
import { isProfileSectionId, PROFILE_BUNDLE_MAX_BYTES, type ProfileBundleErrorResponse, type ProfileSectionId } from 'michi-shared';
import { requestAgentOwnerOrNull } from '../services/agentOwner';
import { collectProfile, type ProfileOwner } from '../services/profileBundle/collect';
import { assertPassphrase, openProfileBundle, sealProfileBundle } from '../services/profileBundle/crypto';
import { ProfileBundleError } from '../services/profileBundle/errors';
import { applyProfileImport, previewProfileImport } from '../services/profileBundle/importer';
import { parseProfilePayload } from '../services/profileBundle/payload';
import { requireUiRequest } from './middleware/uiToken';

/**
 * Settings › Backup › Move to another Michi: export, preview and import a
 * profile bundle (services/profileBundle). Only Michi's UI may call these: a
 * bundle holds the owner's memory, and an import changes settings that steer
 * every agent, so an agent must not be able to read one out or slip one in
 * (middleware/uiToken.ts). A remote Michi is reached through the desktop
 * app's proxy, whose bearer token passes that check there.
 */
export function setupProfileBundleRoutes(options: {
  /** After prefs or agent settings were written: what PUT /prefs applies (server.ts). */
  onPrefsWritten?: () => Promise<void> | void;
} = {}): express.Router {
  const router = express.Router();
  const uiOnly = requireUiRequest();

  function owner(req: express.Request, res: express.Response): ProfileOwner | null {
    const cloud = process.env.MICHI_CLOUD === '1';
    const ownerUserId = requestAgentOwnerOrNull(req.user?.id);
    if (!ownerUserId) { res.status(401).json({ error: 'authentication_required' }); return null; }
    return { ownerUserId, cloud, ...(cloud && req.user?.id ? { userId: req.user.id } : {}) };
  }

  function fail(res: express.Response, error: unknown): void {
    if (error instanceof ProfileBundleError) {
      const body: ProfileBundleErrorResponse = { error: error.code, message: error.message };
      res.status(error.code === 'too_large' ? 413 : 400).json(body);
      return;
    }
    res.status(500).json({ error: 'internal', message: error instanceof Error ? error.message : String(error) });
  }

  async function open(body: unknown) {
    const { bundle, passphrase } = (body ?? {}) as { bundle?: unknown; passphrase?: unknown };
    return parseProfilePayload(await openProfileBundle(bundle, passphrase));
  }

  router.post('/profile-bundle/export', uiOnly, async (req, res) => {
    const who = owner(req, res);
    if (!who) return;
    try {
      const passphrase = (req.body as { passphrase?: unknown } | undefined)?.passphrase;
      assertPassphrase(passphrase);
      const bundle = await sealProfileBundle(collectProfile(who), passphrase);
      const text = JSON.stringify(bundle);
      if (Buffer.byteLength(text) > PROFILE_BUNDLE_MAX_BYTES) {
        throw new ProfileBundleError('too_large', 'The profile is too large to import anywhere: the skill library holds large files');
      }
      res.setHeader('Cache-Control', 'no-store');
      res.type('application/json').send(text);
    } catch (error) { fail(res, error); }
  });

  router.post('/profile-bundle/preview', uiOnly, async (req, res) => {
    const who = owner(req, res);
    if (!who) return;
    try {
      const { payload, dropped } = await open(req.body);
      res.json(previewProfileImport(payload, who, dropped));
    } catch (error) { fail(res, error); }
  });

  router.post('/profile-bundle/import', uiOnly, async (req, res) => {
    const who = owner(req, res);
    if (!who) return;
    try {
      const raw = (req.body as { sections?: unknown } | undefined)?.sections;
      const sections = new Set<ProfileSectionId>(Array.isArray(raw) ? raw.filter(isProfileSectionId) : []);
      if (!sections.size) throw new ProfileBundleError('invalid_file', 'Choose what to import');
      const { payload } = await open(req.body);
      const result = applyProfileImport(payload, who, sections);
      const changedSettings = result.sections.some((section) => (section.id === 'prefs' || section.id === 'agent') && section.update > 0);
      if (changedSettings) await options.onPrefsWritten?.();
      res.json(result);
    } catch (error) { fail(res, error); }
  });

  return router;
}
