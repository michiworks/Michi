import path from 'node:path';
import { Router, type Request } from 'express';
import { BOT_WORK_ROUTES, type BotProfileInput, type WorkAttachment } from 'michi-shared';
import { requestAgentOwner } from '../services/agentOwner';
import { BotError } from '../services/bots/contract';
import type { WorkSpeech } from '../services/bots/work/contract';
import { conversationPlace } from '../services/bots/work/caller';
import { workDecisions } from '../services/bots/work/decisions';
import { workEdits } from '../services/bots/work/edits';
import { botMemory } from '../services/bots/work/memory';
import { archiveProfile, createProfile, readyBots, updateProfile } from '../services/bots/work/profiles';
import { routinesOf, runRoutineNow, setRoutineEnabled } from '../services/bots/work/routines';
import { workSnapshots } from '../services/bots/work/snapshot';
import { openInWords, workSuggestions } from '../services/bots/work/suggestions';
import { workTasks } from '../services/bots/work/tasks';
import { isObject, pageBody, pageErrors, pageId, pageQuery, route } from './pageRouteKit';
import { requireRequestAccess } from './middleware/sessionAccess';

const PROFILE_FIELDS = ['name', 'charter', 'seed', 'hue', 'scope', 'homeWorkspaceId', 'runtime', 'permissionTier'];
const STATUS = { not_found: 404, forbidden: 403, conflict: 409, invalid: 400, layer: 400, unavailable: 503 } as const;
const IDS_MAX = 500;
const FILES_MAX = 20;

function ids(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > IDS_MAX) throw new BotError('invalid', `Invalid ${name}`);
  return value.map(id => pageId(id, name));
}
function whole(value: unknown, name: string): number {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw new BotError('invalid', `Invalid ${name}`);
  return n as number;
}
function files(value: unknown): WorkAttachment[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > FILES_MAX || !value.every(file => isObject(file) && typeof file.name === 'string' && typeof file.absPath === 'string' && path.isAbsolute(file.absPath))) {
    throw new BotError('invalid', 'Invalid attachments');
  }
  return (value as WorkAttachment[]).map(({ name, absPath }) => ({ name, absPath }));
}
function said(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new BotError('invalid', 'Say something first');
  return value;
}

/** What Bot mode reads and does (shared BOT_WORK_ROUTES). The stores check that a thing is the owner's. */
export function setupBotWorkRoutes(speech: WorkSpeech): Router {
  const router = Router();
  const access = requireRequestAccess;
  const owner = (req: Request) => requestAgentOwner(req.user?.id);
  const task = (req: Request) => pageId(req.params.taskId, 'taskId');
  const bot = (req: Request) => pageId(req.params.botId, 'botId');
  const suggestion = (req: Request) => pageId(req.params.suggestionId, 'suggestionId');
  const job = (req: Request) => pageId(req.params.jobId, 'jobId');

  router.get(BOT_WORK_ROUTES.snapshot, access, route(async (req, res) => {
    pageQuery(req, []);
    await readyBots(owner(req));
    res.json(workSnapshots.read(owner(req)));
  }));
  router.get(BOT_WORK_ROUTES.tree, access, route((req, res) => { pageQuery(req, []); res.json(workSnapshots.tree(owner(req), task(req))); }));
  router.get(BOT_WORK_ROUTES.place, access, route((req, res) => {
    pageQuery(req, []);
    res.json({ place: conversationPlace(pageId(req.params.nodeId, 'nodeId'), owner(req)) });
  }));
  router.post(BOT_WORK_ROUTES.say, access, route(async (req, res) => {
    const body = pageBody(req, ['text', 'decisionId', 'attachments'], { sizeCap: false });
    const attachments = files(body.attachments);
    res.json(await speech.say(owner(req), task(req), {
      text: said(body.text), by: 'user',
      ...(body.decisionId === undefined ? {} : { decisionId: pageId(body.decisionId, 'decisionId') }),
      ...(attachments ? { attachments } : {}),
    }));
  }));
  router.post(BOT_WORK_ROUTES.halt, access, route((req, res) => { pageBody(req, []); res.json({ task: workTasks.halt(owner(req), task(req)) }); }));
  router.post(BOT_WORK_ROUTES.resume, access, route((req, res) => { pageBody(req, []); res.json({ task: workTasks.resume(owner(req), task(req)) }); }));
  router.post(BOT_WORK_ROUTES.close, access, route((req, res) => {
    const { outcome } = pageBody(req, ['outcome']);
    if (outcome !== 'done' && outcome !== 'dropped') throw new BotError('invalid', 'Invalid outcome');
    res.json({ task: workTasks.close(owner(req), task(req), { outcome, by: 'user' }) });
  }));
  router.post(BOT_WORK_ROUTES.seen, access, route((req, res) => {
    const body = pageBody(req, ['taskIds', 'decisionIds']);
    const taskIds = ids(body.taskIds, 'taskIds');
    workTasks.seen(owner(req), { taskIds, decisionIds: ids(body.decisionIds, 'decisionIds') });
    for (const id of taskIds) workTasks.textSeen(owner(req), id);
    res.json({});
  }));
  router.post(BOT_WORK_ROUTES.answer, access, route((req, res) => {
    const { option, text } = pageBody(req, ['option', 'text']);
    if ((option === undefined) === (text === undefined)) throw new BotError('invalid', 'Answer with an option or in words');
    res.json({ decision: workDecisions.answer(owner(req), pageId(req.params.decisionId, 'decisionId'), {
      by: 'user', ...(option === undefined ? { text: said(text) } : { option: option as number }),
    }) });
  }));

  router.post(BOT_WORK_ROUTES.profiles, access, route(async (req, res) => {
    res.status(201).json({ bot: await createProfile(owner(req), pageBody(req, PROFILE_FIELDS) as unknown as BotProfileInput) });
  }));
  router.patch(BOT_WORK_ROUTES.profile, access, route((req, res) => {
    const body = pageBody(req, [...PROFILE_FIELDS, 'expectRevision']);
    const expectRevision = whole(body.expectRevision, 'expectRevision');
    res.json({ bot: updateProfile(owner(req), bot(req), { ...(body as Partial<BotProfileInput>), expectRevision }) });
  }));
  router.post(BOT_WORK_ROUTES.archive, access, route((req, res) => {
    const { archived } = pageBody(req, ['archived']);
    if (typeof archived !== 'boolean') throw new BotError('invalid', 'archived must be true or false');
    res.json({ bot: archiveProfile(owner(req), bot(req), archived) });
  }));

  router.post(BOT_WORK_ROUTES.comment, access, route(async (req, res) => {
    const { noteId } = pageBody(req, ['noteId']);
    res.json(await workEdits.comment(owner(req), pageId(req.params.pageId, 'pageId'), pageId(noteId, 'noteId')));
  }));
  router.get(BOT_WORK_ROUTES.edits, access, route((req, res) => {
    pageQuery(req, []);
    res.json({ edits: workEdits.of(owner(req), pageId(req.params.pageId, 'pageId')) });
  }));
  router.post(BOT_WORK_ROUTES.pick, access, route((req, res) => {
    const { version } = pageBody(req, ['version']);
    res.json({ edit: workEdits.pick(owner(req), pageId(req.params.editId, 'editId'), version as number) });
  }));

  router.get(BOT_WORK_ROUTES.memory, access, route((req, res) => { pageQuery(req, []); res.json(botMemory(owner(req), bot(req))); }));
  router.get(BOT_WORK_ROUTES.routines, access, route((req, res) => { pageQuery(req, []); res.json({ routines: routinesOf(owner(req), bot(req)) }); }));
  router.patch(BOT_WORK_ROUTES.routine, access, route((req, res) => {
    const { enabled } = pageBody(req, ['enabled']);
    if (typeof enabled !== 'boolean') throw new BotError('invalid', 'enabled must be true or false');
    setRoutineEnabled(owner(req), bot(req), job(req), enabled);
    res.json({ routines: routinesOf(owner(req), bot(req)) });
  }));
  router.post(BOT_WORK_ROUTES.runRoutine, access, route(async (req, res) => {
    pageBody(req, []);
    await runRoutineNow(owner(req), bot(req), job(req));
    res.json({ started: true });
  }));

  router.post(BOT_WORK_ROUTES.open, access, route(async (req, res) => {
    const { text } = pageBody(req, ['text'], { sizeCap: false });
    res.status(201).json({ task: await openInWords(owner(req), bot(req), said(text)) });
  }));
  router.post(BOT_WORK_ROUTES.start, access, route(async (req, res) => {
    pageBody(req, []);
    res.json({ task: await workSuggestions.start(owner(req), suggestion(req)) });
  }));
  router.post(BOT_WORK_ROUTES.dismiss, access, route((req, res) => {
    const { dismissed } = pageBody(req, ['dismissed']);
    if (typeof dismissed !== 'boolean') throw new BotError('invalid', 'dismissed must be true or false');
    workSuggestions.dismiss(owner(req), suggestion(req), dismissed);
    res.json({});
  }));

  router.use(pageErrors('Bot work request failed', error => error instanceof BotError
    ? { status: STATUS[error.code], code: error.code, message: error.message } : null));
  return router;
}
