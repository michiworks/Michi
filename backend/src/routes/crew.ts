import { Router } from 'express';
import { isCrewMemoryMode } from 'michi-shared';
import { defaultCrewMemory, saveDefaultCrewMemory } from '../services/crewMemory';
import { getNode, getWorkspace } from '../services/dbRepository';
import { crewGatewayUrl, crewIntegrationStatus } from 'michi-runtime/internal/adapters/crew/crewLaunch';
import { reconnectCrewApp } from 'michi-runtime/internal/adapters/crew/crewOwner';
import { crewEnvOptions } from '../agents/michiKiroOptions';

export function crewRoutes(): Router {
    const router = Router();
    router.use('/crew', (req, res, next) => {
        if (process.env.MICHI_CLOUD === '1' && !req.user?.id) return res.status(401).json({ error: 'Authentication required' });
        next();
    });
    router.get('/crew/status', (_req, res) => res.json(crewIntegrationStatus(crewEnvOptions())));
    // Records the Kiro Crew owner's enable of Michi's Crew App again (Kiro Crew 0.13).
    // Only on this host's own request: a cloud user is not the Gateway's owner.
    router.post('/crew/reconnect', async (_req, res) => {
        if (process.env.MICHI_CLOUD === '1') return res.status(403).json({ error: 'Reconnect Crew from the machine that runs Kiro Crew' });
        try {
            await reconnectCrewApp({ ...crewEnvOptions(),
                baseUrl: crewGatewayUrl({ gatewayUrl: process.env.CREW_GATEWAY_URL, port: process.env.KIROCREW_PORT }) });
            return res.json({ ok: true, status: crewIntegrationStatus(crewEnvOptions()) });
        } catch (error) {
            const code = (error as { code?: unknown }).code;
            return res.status(502).json({ error: (error as Error).message, ...(typeof code === 'string' ? { code } : {}) });
        }
    });
    router.get('/crew/memory', (req, res) => {
        const nodeId = req.query.nodeId;
        let mode = null;
        if (nodeId !== undefined) {
            if (typeof nodeId !== 'string') return res.status(400).json({ error: 'Invalid nodeId' });
            const node = getNode(nodeId);
            if (!node || node.deleted_at || (process.env.MICHI_CLOUD === '1'
                && (!req.user?.id || getWorkspace(node.workspace_id)?.owner_user_id !== req.user.id))) {
                return res.status(404).json({ error: 'Chat not found' });
            }
            mode = isCrewMemoryMode(node.crew_memory_mode) ? node.crew_memory_mode : null;
        }
        return res.json({ defaultMode: defaultCrewMemory(req.user?.id), mode });
    });
    router.post('/crew/memory', (req, res) => {
        if (!isCrewMemoryMode(req.body?.defaultMode)) return res.status(400).json({ error: 'Invalid Crew memory mode' });
        saveDefaultCrewMemory(req.body.defaultMode, req.user?.id);
        return res.json({ defaultMode: req.body.defaultMode });
    });
    return router;
}
