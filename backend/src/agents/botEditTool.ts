/**
 * edit_bot: a conversation lists the user's Bots and creates, changes,
 * archives or restores one. A Bot's name, face, colour and model change at
 * once; what it looks after, where it works, a new Bot, archiving and
 * restoring wait for the user's single-use card, and after outside content
 * everything does. Permissions stay the user's own (owner 2026-12-30).
 */
import {
  BOT_DEFAULT_PERMISSION_TIER, BOT_HUE_NAMES,
  type BotProfile, type BotProfileInput, type BotRuntimeProfile, type BotScope,
} from 'michi-shared';
import { resolveRuntimeProfile } from '../services/agentConfig';
import { BotError } from '../services/bots/contract';
import { botModeFeature } from '../services/bots/featureGate';
import { liveWorkspaces, workCaller } from '../services/bots/work/caller';
import { archiveProfile, createProfile, profilesOf, updateProfile } from '../services/bots/work/profiles';
import { resolveNewThreadProfile } from '../services/threadProfile';
import { readOutsideContent } from '../services/turnTrust';
import { chatEditConflict, chatEditNote, declinedChatEdit, quotedChangeText, requireChatEdit, requireSameChatEditTurn, type ChatEditCaller } from './chatEditApproval';
import type { HostApprover } from './hostApproval';
import { getModelReasoningOptions } from './modelReasoning';
import { getRuntime, listRuntimes } from './registry';
import { CodedToolError, codedErrorResult, jsonResult, type McpTextResult } from './tools/types';
import { hasProviders, type AgentReasoning, type AgentRuntime } from './types';

export const EDIT_BOT_TOOL = 'edit_bot';

const ACTIONS = ['list', 'create', 'update', 'archive', 'restore'] as const;
type Action = typeof ACTIONS[number];
const TEXT_FIELDS = ['name', 'charter', 'runtime', 'provider', 'model', 'effort', 'face', 'color'] as const;
type Fields = Partial<Record<typeof TEXT_FIELDS[number], string>> & { where?: string[] };
const EVERY_PROJECT = 'every project';
/** Models an unknown one is answered with. */
const MODELS_SHOWN = 40;

const invalid = (message: string) => new CodedToolError('INVALID_ARGUMENT', message);
const same = (a: string, b: string) => a.toLocaleLowerCase() === b.trim().toLocaleLowerCase();

function readArgs(raw: unknown): { action: Action; bot?: string; fields: Fields } {
  const args = raw as { action?: unknown; bot?: unknown; fields?: unknown } | null;
  if (!args || typeof args !== 'object' || !ACTIONS.includes(args.action as Action)) throw invalid(`Pass an action: ${ACTIONS.join(', ')}.`);
  const action = args.action as Action, fields: Fields = {};
  if (args.bot !== undefined && (typeof args.bot !== 'string' || !args.bot.trim())) throw invalid('bot is a Bot’s name or id.');
  const given = args.fields === undefined || args.fields === null ? {} : args.fields;
  if (typeof given !== 'object' || Array.isArray(given)) throw invalid('fields is an object.');
  for (const [key, value] of Object.entries(given)) {
    if (/permission|tier/i.test(key)) throw new CodedToolError('REFUSED', 'Only the user changes what a Bot may do without asking: Bots › the Bot › Permissions.');
    if (key === 'where') {
      if (!Array.isArray(value) || value.some(place => typeof place !== 'string')) throw invalid('where is a list of project names.');
      fields.where = value as string[];
    } else if ((TEXT_FIELDS as readonly string[]).includes(key)) {
      if (typeof value !== 'string' || (key !== 'charter' && !value.trim())) throw invalid(`${key} is a text.`);
      fields[key as typeof TEXT_FIELDS[number]] = value.trim();
    } else throw invalid(`Unknown field: ${key}. Fields: ${[...TEXT_FIELDS, 'where'].join(', ')}.`);
  }
  if (action === 'create' && !fields.name) throw invalid('A new Bot needs a name.');
  if (action === 'update' && !Object.keys(fields).length) throw invalid(`Pass the fields to change: ${[...TEXT_FIELDS, 'where'].join(', ')}.`);
  return { action, fields, ...(args.bot === undefined ? {} : { bot: args.bot as string }) };
}

function scopeNamed(owner: string, places: readonly string[]): BotScope[] {
  const all = liveWorkspaces(owner);
  if (!places.length || places.some(place => same(EVERY_PROJECT, place))) return [{ workspaceId: null }];
  return places.map(place => {
    const slash = place.indexOf('/'), whole = all.filter(one => one.id === place || same(one.name, place));
    const found = whole.length || slash < 1 ? whole : all.filter(one => one.id === place.slice(0, slash) || same(one.name, place.slice(0, slash)));
    if (found.length !== 1) {
      throw invalid(found.length ? `Several projects are called “${place}”: name one by its id (${found.map(one => one.id).join(', ')}).`
        : `There is no project “${place}”. There are: ${all.map(one => one.name).join(', ')}.`);
    }
    return whole.length ? { workspaceId: found[0]!.id } : { workspaceId: found[0]!.id, path: place.slice(slash + 1) };
  });
}
function whereText(owner: string, scope: readonly BotScope[]): string {
  const names = new Map(liveWorkspaces(owner).map(one => [one.id, one.name]));
  return scope.length === 0 || scope.some(place => place.workspaceId === null) ? EVERY_PROJECT
    : scope.map(place => `${names.get(place.workspaceId!) ?? 'a project that is gone'}${place.path ? `/${place.path}` : ''}`).join(', ');
}

/** The provider and model that `asked` names, by id or by the name the model picker shows. */
async function modelNamed(runtime: AgentRuntime, asked: string, provider: string | null): Promise<{ providerId: string | null; modelId: string }> {
  const others = runtime.capabilities.providerModels && hasProviders(runtime) ? (await runtime.listProviders()).filter(one => one.hasKey !== false && one.hasChatModels !== false).map(one => one.id) : [];
  const offered: string[] = [];
  for (const providerId of runtime.capabilities.providerModels ? new Set([...(provider ? [provider] : []), ...others]) : [null]) {
    const models = await runtime.listModels?.({ provider: providerId ?? undefined }) ?? [];
    const found = models.find(model => model.id === asked) ?? models.find(model => same(model.id, asked) || same(model.label ?? model.id, asked));
    if (found) return { providerId, modelId: found.id };
    offered.push(...models.map(model => model.id));
  }
  throw invalid(offered.length ? `${runtime.id} has no model “${asked}”. It has: ${offered.slice(0, MODELS_SHOWN).join(', ')}${offered.length > MODELS_SHOWN ? ', …' : ''}.`
    : `${runtime.id} lists no models now, so “${asked}” cannot be checked.`);
}

async function runtimeWanted(owner: string, before: BotRuntimeProfile | null, fields: Fields): Promise<BotRuntimeProfile | undefined> {
  if (!fields.runtime && !fields.provider && !fields.model && !fields.effort) return undefined;
  const userId = process.env.MICHI_CLOUD === '1' ? owner : undefined;
  const runtimes = listRuntimes(), id = fields.runtime ?? before?.runtimeId ?? null;
  const runtime = id === null ? undefined : getRuntime(id) ?? runtimes.find(one => same(one.id, id));
  if (!runtime) throw invalid(`${id === null ? 'Name the runtime of the model.' : `There is no runtime “${id}”.`} There are: ${runtimes.map(one => one.id).join(', ')}.`);
  const kept = before?.runtimeId === runtime.id ? before : null;
  const usual = resolveRuntimeProfile(runtime.id, runtime.capabilities.providerModels === true, fields.provider ? { providerId: fields.provider } : {}, userId);
  const picked = fields.model ? await modelNamed(runtime, fields.model, fields.provider ?? kept?.providerId ?? usual.providerId)
    : kept && !fields.provider ? { providerId: kept.providerId ?? null, modelId: kept.modelId } : usual;
  const effort = (fields.effort ?? kept?.reasoning ?? null) as AgentReasoning | null;
  if (fields.effort) {
    const { levels } = await getModelReasoningOptions(runtime, picked.modelId, picked.providerId, null);
    if (!levels.includes(fields.effort as AgentReasoning)) throw invalid(levels.length ? `This model’s efforts are: ${levels.join(', ')}.` : 'This model has no efforts to choose from.');
  }
  const profile = await resolveNewThreadProfile(runtime, { ...picked, reasoning: effort });
  if (!profile.modelId) throw invalid(`Name a model of ${runtime.id}.`);
  return { runtimeId: runtime.id, ...profile, modelId: profile.modelId };
}

async function wanted(owner: string, before: BotProfile | null, fields: Fields): Promise<Partial<BotProfileInput>> {
  const hue = fields.color === undefined ? undefined : BOT_HUE_NAMES.findIndex(name => same(name, fields.color!));
  if (hue === -1) throw invalid(`color is one of: ${BOT_HUE_NAMES.map(name => name.toLowerCase()).join(', ')}.`);
  const runtime = await runtimeWanted(owner, before?.runtime ?? null, fields);
  return {
    ...(fields.name === undefined ? {} : { name: fields.name }), ...(fields.face === undefined ? {} : { seed: fields.face }), ...(hue === undefined ? {} : { hue }),
    ...(runtime ? { runtime } : {}), ...(fields.where ? { scope: scopeNamed(owner, fields.where) } : {}), ...(fields.charter === undefined ? {} : { charter: fields.charter }),
  };
}

/** The card's order: a long text comes last. */
const SHOWN = ['name', 'seed', 'hue', 'runtime', 'scope', 'charter'] as const;
type Shown = typeof SHOWN[number];
const LABEL: Record<Shown, string> = { name: 'Name', seed: 'Face', hue: 'Color', runtime: 'Model', scope: 'Where', charter: 'What it looks after' };
const modelText = ({ runtimeId, modelId, reasoning }: BotRuntimeProfile) => [runtimeId, modelId, reasoning].filter(Boolean).join(' · ');
function fieldText(owner: string, key: Shown, bot: Partial<BotProfileInput>): string {
  switch (key) {
    case 'name': return bot.name!;
    case 'seed': return bot.seed!;
    case 'hue': return BOT_HUE_NAMES[bot.hue!]!;
    case 'runtime': return modelText(bot.runtime!);
    case 'scope': return whereText(owner, bot.scope ?? []);
    case 'charter': return quotedChangeText(bot.charter ?? '');
  }
}

function view(owner: string, bot: BotProfile, own: string | null) {
  return {
    id: bot.id, name: bot.name, ...(bot.id === own ? { you: true } : {}), ...(bot.builtin ? { builtin: true } : {}), ...(bot.archivedAt === null ? {} : { archived: true }),
    charter: bot.charter, where: whereText(owner, bot.scope), runtime: bot.runtime.runtimeId, ...(bot.runtime.providerId ? { provider: bot.runtime.providerId } : {}),
    model: bot.runtime.modelId, effort: bot.runtime.reasoning ?? null, face: bot.seed, color: BOT_HUE_NAMES[bot.hue]!.toLowerCase(), permissions: bot.permissionTier,
  };
}

function botNamed(all: readonly BotProfile[], label: string | undefined, own: string | null, archived: boolean): BotProfile {
  const among = all.filter(bot => (bot.archivedAt !== null) === archived);
  const found = label === undefined ? among.find(bot => bot.id === own) : among.find(bot => bot.id === label.trim()) ?? among.find(bot => same(bot.name, label));
  if (found) return found;
  if (label === undefined) throw invalid('Name the Bot.');
  throw new CodedToolError('NOT_FOUND', `There is no ${archived ? 'archived ' : ''}Bot “${label}”.${among.length ? ` There are: ${among.map(bot => bot.name).join(', ')}.` : ''}`);
}

const VERB = { create: 'Create', update: 'Change', archive: 'Archive', restore: 'Restore' } as const;

export async function botEditTool(caller: ChatEditCaller, raw: unknown, approve: HostApprover): Promise<McpTextResult> {
  try {
    const asked = requireChatEdit(caller), { ownerUserId: owner, nodeId } = asked;
    if (!botModeFeature.isEnabled()) throw new CodedToolError('UNAVAILABLE', 'Bots are off. They are turned on in Settings › Experimental › Bots.');
    const { action, bot: label, fields } = readArgs(raw), all = profilesOf(owner), own = workCaller(nodeId, owner)?.botId ?? null;
    if (action === 'list') return jsonResult({ bots: all.map(bot => view(owner, bot, own)) });
    const bot = action === 'create' ? null : botNamed(all, label, own, action === 'restore');
    const input = action === 'create' || action === 'update' ? await wanted(owner, bot, fields) : {};
    const changed = SHOWN.filter(key => input[key] !== undefined && JSON.stringify(input[key]) !== JSON.stringify(bot?.[key]));
    if (action === 'update' && !changed.length) return jsonResult({ status: 'unchanged', bot: view(owner, bot!, own) });
    if (bot?.builtin && (action === 'archive' || changed.some(key => key === 'name' || key === 'seed' || key === 'hue'))) {
      throw new CodedToolError('REFUSED', action === 'archive' ? 'Michi stays.' : 'Michi keeps its name and face.');
    }

    if (action !== 'update' || changed.includes('charter') || changed.includes('scope') || readOutsideContent(nodeId)) {
      const name = bot?.name ?? input.name!, lines = chatEditNote(nodeId);
      if (action === 'create') {
        for (const key of SHOWN) if (input[key] !== undefined && key !== 'name' && key !== 'charter') lines.push(`${LABEL[key]}: ${fieldText(owner, key, input)}`);
        if (!input.scope) lines.push(`${LABEL.scope}: ${EVERY_PROJECT}`);
        lines.push(`Permissions: ${BOT_DEFAULT_PERMISSION_TIER === 'trust' ? 'Trust' : BOT_DEFAULT_PERMISSION_TIER}`);
        if (input.charter) lines.push(`${LABEL.charter}: ${fieldText(owner, 'charter', input)}`);
      } else if (action === 'update') {
        for (const key of changed) lines.push(`${LABEL[key]}: ${fieldText(owner, key, bot!)} → ${fieldText(owner, key, input)}`);
      } else lines.push(action === 'archive' ? 'Its open tasks and routines stop until it is restored.' : 'The tasks and routines that stopped with it go on.');
      const approval = await approve({
        toolName: EDIT_BOT_TOOL, title: `${VERB[action]} Bot “${name}”?`, lines,
        approveLabel: action === 'update' ? 'Save' : VERB[action], presentation: { verb: VERB[action], subject: name },
      });
      if (!approval.approved) return declinedChatEdit(approval);
      requireSameChatEditTurn(caller, asked);
    }
    if (bot && profilesOf(owner).find(one => one.id === bot.id)?.revision !== bot.revision) return chatEditConflict();
    switch (action) {
      case 'create': return jsonResult({ status: 'created', bot: view(owner, await createProfile(owner, { ...input, name: input.name! }), own) });
      case 'update': {
        const saved = updateProfile(owner, bot!.id, { ...Object.fromEntries(changed.map(key => [key, input[key]])), expectRevision: bot!.revision });
        return jsonResult({ status: 'updated', bot: view(owner, saved, own), ...(changed.includes('runtime') ? { applies: 'The new model starts with the next turn; tasks already open keep theirs.' } : {}) });
      }
      case 'archive': return jsonResult({ status: 'archived', bot: view(owner, archiveProfile(owner, bot!.id, true), own) });
      case 'restore': return jsonResult({ status: 'restored', bot: view(owner, archiveProfile(owner, bot!.id, false), own) });
    }
  } catch (error) {
    if (error instanceof CodedToolError) return codedErrorResult(error.code, error.message);
    if (error instanceof BotError) return codedErrorResult(error.code.toUpperCase(), error.message);
    throw error;
  }
}
