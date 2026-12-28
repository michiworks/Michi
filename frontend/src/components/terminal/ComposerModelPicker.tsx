import React, { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useId } from 'react';
import { flushSync } from 'react-dom';
import { useIsPresent } from 'motion/react';
import { emptyModelPickerPreferences, modelPickerKey, resolveReasoningOptions,
  type ModelPickerIdentity, type ModelPickerPreferences } from 'michi-shared';
import type { AgentCapabilities, AgentModelInfo, AgentProviderInfo, AgentReasoning, AgentStatus } from '../../services/api';
import type { ResolvedNodeBinding } from '../../state/nodeBindingResolution';
import { measureSurface, PopoverSurface, HoverTip } from '../ui/Popover';
import { pickMenuSide, useAnchoredPosition } from '../ui/useAnchoredPosition';
import { useBackLayer } from '../../lib/backStack';
import { CheckIcon, RetryIcon, ClaudeMarkIcon, OpenAIMarkIcon,
  KiroMarkIcon, GeminiMarkIcon, CpuIcon, ImageOffIcon, NetworkIcon, SearchIcon, ServerIcon, StarIcon, WavesIcon } from './icons';
import { REASONING_LABELS, composerMenuBelowEdge, type PaneMenuAnchor } from './PaneComposerToolbarLeft';
import { resolveComposerModel, resolveComposerReasoning } from './composerReasoning';
import { useEffortSlider } from './useEffortSlider';
import { isImeComposing } from '../../lib/ime';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { visibleHeightOf } from '../../hooks/useKeyboardInset';
import { useModelPickerCatalogs, type PickerGroup } from './useModelPickerCatalogs';
import { favoriteSlots, nearestModelEffort, splitModelLabel } from './modelPickerState';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import { PhoneModelPicker } from './PhoneModelPicker';
import './ComposerModelPicker.css';

type SelectionHandler<T> = (value: T) => void | Promise<void>;
/** A chat's Ultracode choice and the live session's report of it. */
export interface ComposerUltracode {
  enabled: boolean;
  /** False when the live session cannot run it (its model or setup); unknown when absent. */
  available?: boolean;
}

/** What the Ultracode switch says under its label. */
function ultracodeNote(ultracode: ComposerUltracode): string {
  if (ultracode.available === false) return ultracode.enabled
    ? 'On, but this model or setup cannot run it'
    : 'Not available with this model or setup';
  return 'A multi-agent workflow for each task. Uses many more tokens.';
}

/** A footer switch: its name, then the shared Switch track (index.css .ui-switch); `note` is its tip. */
function PickerSwitch({ name, note, checked, disabled, unavailable, onClick }: {
  name: string;
  note?: string;
  checked: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  onClick: () => void;
}) {
  return <HoverTip label={note ?? name} disabled={!note}>
    <button type="button" role="switch" aria-checked={checked} disabled={disabled}
      className="composer-picker-switch" data-unavailable={unavailable || undefined} onClick={onClick}>
      {name}
      <span className="ui-switch" aria-hidden="true"><span className="ui-switch__knob" /></span>
    </button>
  </HoverTip>;
}

/**
 * The effort of the model in use: a slider over its levels' names. The input
 * lies over the names too, so a click on one is a click on its stop.
 */
function EffortSlider({ ref, levels, value, disabled, onSelect }: {
  /** Moves by one level, for the arrow keys while focus is in the search field. */
  ref: React.Ref<{ step: (by: 1 | -1) => void }>;
  levels: readonly AgentReasoning[]; value?: AgentReasoning; disabled: boolean;
  onSelect: (value: AgentReasoning) => Promise<boolean>;
}) {
  const { current, index, progress, commit, rangeProps } = useEffortSlider({ levels, value, onSelect });
  useImperativeHandle(ref, () => ({ step: (by) => {
    const next = levels[index + by];
    if (next && !disabled) commit(next);
  } }));
  return <div className="composer-picker-effort">
    <input {...rangeProps} className="composer-picker-range" disabled={disabled} style={{ '--effort': progress } as React.CSSProperties} />
    <div className="composer-picker-levels" aria-hidden="true">
      {levels.map((level, i) => <span key={level} data-lit={level === current || undefined}
        style={{ '--effort': i / (levels.length - 1) } as React.CSSProperties}>{/* "Minimal" would touch "Low" on Pi's six levels. */level === 'minimal' ? 'Min' : REASONING_LABELS[level] ?? level}</span>)}
    </div>
  </div>;
}

export interface ComposerModelPickerProps {
  anchor: PaneMenuAnchor;
  zIndex?: React.CSSProperties['zIndex'];
  /** The backend `agentStatus` is of, which the catalogs and favorites are read from too; undefined is the active one. */
  connectionId: string | undefined;
  /** The model producing the current reply, separate from the next-message choice. */
  runningModel?: ModelPickerIdentity;
  /** The chat's own model and effort, without a queued change; picking it again keeps that effort. */
  savedBinding?: ResolvedNodeBinding;
  agentStatus: AgentStatus | null;
  resolvedBinding: ResolvedNodeBinding;
  catalogCapabilities: AgentCapabilities | null;
  providerModels: readonly AgentModelInfo[];
  providers?: readonly AgentProviderInfo[];
  modelsLoading: boolean;
  modelsWaiting?: boolean;
  modelsError: string | null;
  onSwitchRuntime: SelectionHandler<string>;
  onSaveProvider?: SelectionHandler<string>;
  onSaveModel: SelectionHandler<string>;
  onSaveReasoning: SelectionHandler<AgentReasoning>;
  onRetryModels: () => void;
  onClose: () => void;
  /** The chat's Ultracode choice; offered when the runtime has it (capabilities.ultracode). */
  ultracode?: ComposerUltracode;
  onSaveUltracode?: SelectionHandler<boolean>;
  /** The chat's speed tier (null: standard); offered for the tiers its model lists. */
  serviceTier?: string | null;
  onSaveServiceTier?: SelectionHandler<string | null>;
}

interface PickerModel extends ModelPickerIdentity { info: AgentModelInfo; group: PickerGroup }
const identity = (m: ModelPickerIdentity): ModelPickerIdentity => ({ runtime: m.runtime, provider: m.provider, model: m.model });
/** Whose model it is. A maker without a drawn mark shows `label`'s initial. */
export function ModelIcon({ runtime, provider, label }: { runtime: string; provider?: string; label?: string }) {
  const Icon = runtime === 'claude' ? ClaudeMarkIcon : runtime === 'codex' ? OpenAIMarkIcon
    : runtime === 'kiro' || runtime === 'crew' ? KiroMarkIcon : provider === 'google' ? GeminiMarkIcon
      : provider === 'anthropic' ? ClaudeMarkIcon : provider === 'openai' ? OpenAIMarkIcon
        : provider === 'deepseek' ? WavesIcon : provider === 'openrouter' ? NetworkIcon
          : provider === 'openai-compatible' ? ServerIcon : undefined;
  const drawn = Icon ?? (!label || runtime === 'aki' || (runtime === 'pi' && !provider) ? CpuIcon : undefined);
  return <span className="composer-picker-mark" data-runtime={runtime} data-provider={provider}>
    {drawn ? React.createElement(drawn, { size: 16 }) : <span className="composer-picker-initial" aria-hidden="true">{[...label!][0].toUpperCase()}</span>}
  </span>;
}

/** A model's name, its region or context size after it in quiet text. */
function ModelName({ info }: { info: Pick<AgentModelInfo, 'id' | 'label'> }) {
  const { name, note } = splitModelLabel(info.label || info.id);
  return <>{name}{note && <span className="composer-picker-note">{note}</span>}</>;
}

/** Shows a row's whole name when its column cuts it off. */
function CutNameTip({ name, children }: { name: string; children: React.ReactElement<React.HTMLAttributes<HTMLElement>> }) {
  const [cut, setCut] = useState(false);
  return <HoverTip label={name} disabled={!cut}>{React.cloneElement(children, { onPointerEnter: (event: React.PointerEvent<HTMLElement>) => {
    const text = event.currentTarget.querySelector('.composer-picker-name');
    // Before the mouse event that follows, which starts the tip.
    flushSync(() => setCut(!!text && text.scrollWidth > text.clientWidth));
  } })}</HoverTip>;
}

/** The rail's own tab beside the group ids. */
const FAVORITES = 'favorites';
/** The tab of the model in use, until another is opened. */
const CURRENT = 'current';
const PICKER_HEIGHT = 404;
/** Rows drawn at first and added near the end of the list: a provider can have hundreds. */
const ROWS_STEP = 60;

/** Each owner's preferences as last read, so the picker reopens on its favorites without waiting for the read. */
const lastPreferences = new Map<string, ModelPickerPreferences>();
/** @testonly */
export function resetPickerMemoryForTests() { lastPreferences.clear(); }
/** Opens on the favorites when the model in use is one of them. */
const openingTab = (preferences: ModelPickerPreferences, inUse: ModelPickerIdentity) =>
  [...preferences.pins, ...preferences.slots].some(m => m && modelPickerKey(m) === modelPickerKey(inUse)) ? FAVORITES : CURRENT;

/** The favorites before the catalogs and usage are here to settle them: the pins, then the slots as last stored. */
function openingSlots(preferences?: ModelPickerPreferences): Array<ModelPickerIdentity | null> {
  if (!preferences) return [];
  const known = [...preferences.pins, ...preferences.slots].filter((m): m is ModelPickerIdentity => !!m);
  return favoriteSlots(preferences.pins, known, preferences.slots, new Set(known.map(modelPickerKey)));
}

/** A phone keeps the picker of before 2026-12-21 (owner, 2026-12-22); the desktop has the rail. */
export function ComposerModelPicker(props: ComposerModelPickerProps) {
  return usePhoneLayout() ? <PhoneModelPicker {...props} /> : <RailModelPicker {...props} />;
}

function RailModelPicker(props: ComposerModelPickerProps) {
  const { anchor, resolvedBinding, agentStatus } = props;
  const { groups, scope, ownerScope } = useModelPickerCatalogs(props);
  const activeOwnerScope = useRef(ownerScope);
  activeOwnerScope.current = ownerScope;
  const listId = useId();
  const rowId = (m: ModelPickerIdentity) => `${listId}-${encodeURIComponent(modelPickerKey(m)).replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0).toString(16)}`)}`;
  const present = useIsPresent();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  const mounted = useRef(true);
  const queue = useRef(Promise.resolve());
  const isLive = () => mounted.current && activeOwnerScope.current === ownerScope;
  const savingCount = useRef(0);
  const failures = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [railEdges, setRailEdges] = useState({ top: false, bottom: false });
  const [drawn, setDrawn] = useState({ list: '', count: ROWS_STEP });
  const [preferences, setPreferences] = useState<ModelPickerPreferences>(() => lastPreferences.get(ownerScope) ?? emptyModelPickerPreferences());
  const prefRef = useRef(preferences);
  const [favoritesReady, setFavoritesReady] = useState(false);
  const [favoritesError, setFavoritesError] = useState(false);
  const frozenSlots = useRef<Array<ModelPickerIdentity | null> | null>(null);
  const [slots, setSlots] = useState(() => openingSlots(lastPreferences.get(ownerScope)));
  const [usage, setUsage] = useState<ModelPickerIdentity[]>([]);
  const [preferenceRevision, setPreferenceRevision] = useState(0);
  const [ultracodePending, setUltracodePending] = useState<boolean | null>(null);
  // One tier at a time: turning one on shows the other off at once.
  const [tierPending, setTierPending] = useState<{ id: string | null } | null>(null);
  const effortRef = useRef<{ step: (by: 1 | -1) => void }>(null);
  const effortPicks = useRef(0);
  const modelPicks = useRef(0);
  /** What each rail group had in use when another was picked, so going back to it brings that back. */
  const left = useRef(new Map<string, { key: string; effort?: AgentReasoning }>());
  /** A group clicked before its models were here: its pick waits for them. */
  const awaitedTab = useRef<string | null>(null);
  const [position, setPosition] = useState({ left: anchor.x, top: anchor.y, maxHeight: PICKER_HEIGHT });
  const bindingHasProvider = props.catalogCapabilities?.providerModels
    ?? (resolvedBinding.runtime === agentStatus?.runtime ? agentStatus.capabilities.providerModels : resolvedBinding.runtime === 'pi');
  const selectedInitial = { runtime: resolvedBinding.runtime, provider: bindingHasProvider ? resolvedBinding.provider : undefined,
    model: resolvedBinding.model ?? resolveComposerModel(resolvedBinding, agentStatus, props.providerModels, props.providers)?.id ?? '' };
  const selected = useRef<ModelPickerIdentity>(selectedInitial);
  // Unset, it shows the runtime in use until the first read of the favorites; aiming at a row settles it there.
  const [tab, setTab] = useState(() => { const known = lastPreferences.get(ownerScope); return known && openingTab(known, selectedInitial); });
  const [selectedKey, setSelectedKey] = useState(modelPickerKey(selectedInitial));
  /** The model just clicked, checked while its saves run; a failed one gives the check back. */
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const inUseKey = pickedKey ?? selectedKey;
  const [highlight, setHighlight] = useState(modelPickerKey(selectedInitial));
  const pointer = useRef({ x: 0, y: 0 });
  /** The keyboard was used last: rows that move under a resting pointer do not take the highlight. */
  const keyboardLast = useRef(false);
  useLayoutEffect(() => { propsRef.current = props; prefRef.current = preferences; });
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    if (!savingCount.current) {
      const before = modelPickerKey(selected.current), now = modelPickerKey(selectedInitial);
      selected.current = selectedInitial;
      setSelectedKey(now);
      // Not aimed at another model: the highlight follows the one in use.
      setHighlight(shown => shown === before ? now : shown);
    }
  }, [selectedInitial.runtime, selectedInitial.provider, selectedInitial.model]); // selection is acknowledged by the parent

  const keepPreferences = (next: ModelPickerPreferences) => {
    prefRef.current = next; setPreferences(next); lastPreferences.set(ownerScope, next);
  };
  useEffect(() => {
    let alive = true;
    frozenSlots.current = null;
    setSlots(openingSlots(lastPreferences.get(ownerScope)));
    setPreferences(lastPreferences.get(ownerScope) ?? emptyModelPickerPreferences());
    setFavoritesReady(false);
    setFavoritesError(false);
    void fetchModelPickerData(scope.base).then(data => {
      if (!alive) return;
      keepPreferences(data.preferences);
      setSlots(openingSlots(data.preferences));
      setUsage(data.usage);
      setFavoritesReady(true);
      setTab(open => open ?? openingTab(data.preferences, selected.current));
    }, () => { if (alive) { setFavoritesError(true); setFavoritesReady(true); } });
    return () => { alive = false; };
  }, [ownerScope, preferenceRevision]);

  const allModels: PickerModel[] = groups.flatMap(group => group.models.map(info => ({ runtime: group.runtime, provider: group.provider, model: info.id, info, group })));
  const currentGroup = groups.find(g => g.runtime === selected.current.runtime && g.provider === selected.current.provider)
    ?? groups.find(g => g.runtime === selected.current.runtime && !g.provider);
  if (currentGroup && selected.current.model && !allModels.some(m => modelPickerKey(m) === modelPickerKey(selected.current))) {
    allModels.push({ ...selected.current, info: { id: selected.current.model, label: selected.current.model }, group: currentGroup });
  }
  const catalogSignature = allModels.map(modelPickerKey).join('|');
  const anyLoading = groups.some(g => g.loading);
  useEffect(() => {
    if (!favoritesReady || frozenSlots.current || anyLoading) return;
    const next = favoriteSlots(prefRef.current.pins, usage, prefRef.current.slots, new Set(allModels.map(modelPickerKey)));
    frozenSlots.current = next;
    setSlots(next);
    if (JSON.stringify(next) !== JSON.stringify(prefRef.current.slots)) {
      void saveModelPickerPreferences(scope.base, { slots: next }).then(stored => lastPreferences.set(ownerScope, stored), () => { if (mounted.current) setError('Couldn’t save favorite shortcuts'); });
    }
  }, [favoritesReady, anyLoading, catalogSignature, usage, scope.base]);
  const byKey = new Map(allModels.map(m => [modelPickerKey(m), m]));
  const needle = query.trim().toLowerCase();
  const searching = needle !== '';
  const matches = (m: PickerModel) => `${m.info.label ?? ''} ${m.model} ${m.info.description ?? ''} ${m.group.label}`.toLowerCase().includes(needle);
  const favorites = slots.flatMap(m => m && byKey.get(modelPickerKey(m)) ? [byKey.get(modelPickerKey(m))!] : []);
  const activeTab = tab !== FAVORITES && groups.some(g => g.id === tab) ? tab! : tab === FAVORITES || !currentGroup ? FAVORITES : currentGroup.id;
  const activeGroup = groups.find(g => g.id === activeTab);
  const rowsOf = (id: string) => id === FAVORITES ? favorites : allModels.filter(m => m.group.id === id);
  const rows = needle ? allModels.filter(matches) : rowsOf(activeTab);
  const usable = (list: PickerModel[]) => list.filter(m => m.group.providerInfo?.hasKey !== false);
  const navigable = usable(rows);
  // A search aims at its first hit; a tab without the model in use aims at nothing until the arrows or the pointer do.
  const highlighted = navigable.find(m => modelPickerKey(m) === highlight) ?? (searching ? navigable[0] : undefined);
  const listKey = needle ? `search:${needle}` : activeTab;
  const reach = (key: string) => rows.findIndex(m => modelPickerKey(m) === key) + 10;
  const drawnCount = Math.max(drawn.list === listKey ? drawn.count : ROWS_STEP, reach(selectedKey), highlighted ? reach(modelPickerKey(highlighted)) : 0);
  const levelsOf = (m: PickerModel) => resolveReasoningOptions(m.group.capabilities, m.info, m.group.providerInfo).levels;
  const saved = props.savedBinding;
  const savedKey = saved?.model ? modelPickerKey({ runtime: saved.runtime, provider: bindingHasProvider ? saved.provider : undefined, model: saved.model }) : undefined;
  const savedEffort = (m: PickerModel) => (savedKey === modelPickerKey(m) ? saved?.reasoning ?? undefined : undefined);
  // 05A: a model's own effort first; the chat's running effort is its own here.
  const leftEffort = (m: PickerModel) => { const was = left.current.get(m.group.id); return was?.key === modelPickerKey(m) ? was.effort : undefined; };
  const remembered = (m: PickerModel) => nearestModelEffort(levelsOf(m), savedEffort(m) ?? leftEffort(m) ?? preferences.efforts[modelPickerKey(m)]
    ?? preferences.efforts[selectedKey] ?? resolvedBinding.reasoning);
  // The footer is about the model in use alone: the pointer crosses other rows on its way there.
  const inUse = byKey.get(inUseKey);
  const levels = inUse ? levelsOf(inUse) : [];
  const effort = inUse && (!pickedKey && inUseKey === modelPickerKey(selectedInitial)
    ? resolveComposerReasoning(resolvedBinding, agentStatus, props.catalogCapabilities, props.providerModels, props.providers).value
    : remembered(inUse));
  const locked = inUse?.group.providerInfo?.hasKey === false;

  const dismiss = useCallback(() => {
    // The opener kept the composer's focus on pointer-down. Restore that field,
    // falling back to the trigger for keyboard and non-composer callers.
    const target = anchor.trigger?.closest('.terminal-composer')?.querySelector<HTMLElement>('textarea, [contenteditable="true"]') ?? anchor.trigger;
    target?.focus({ preventScroll: true });
    propsRef.current.onClose();
  }, [anchor.trigger]);
  useBackLayer(present, { back: dismiss });
  useLayoutEffect(() => {
    searchRef.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!present) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !surfaceRef.current?.contains(event.target) && !anchor.trigger?.contains(event.target)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event)) return;
      event.preventDefault(); event.stopImmediatePropagation(); dismiss();
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escape, true); };
  }, [present, anchor.trigger, dismiss]);
  useAnchoredPosition({ anchor: anchor.trigger ?? null, surfaceRef,
    dependencies: [anchor, !!error], measure: () => {
      if (!surfaceRef.current) return;
      const rect = measureSurface(surfaceRef.current);
      const trigger = anchor.trigger?.getBoundingClientRect();
      const vp = window.visualViewport;
      const topEdge = vp?.offsetTop ?? 0, leftEdge = vp?.offsetLeft ?? 0;
      const height = vp ? visibleHeightOf(vp) : window.innerHeight, width = vp?.width ?? window.innerWidth;
      const above = (trigger?.top ?? anchor.anchorBottom ?? anchor.y) - 6;
      const below = anchor.trigger ? composerMenuBelowEdge(anchor.trigger) : anchor.y;
      const side = pickMenuSide({ aboveSpace: above - topEdge - 8, belowSpace: topEdge + height - below - 8, wanted: PICKER_HEIGHT, preferBelow: anchor.preferBelow });
      const maxHeight = Math.max(80, Math.min(PICKER_HEIGHT, side === 'above' ? above - topEdge - 8 : topEdge + height - below - 8));
      const next = { left: Math.max(leftEdge + 8, Math.min(anchor.align === 'end' ? (trigger?.right ?? anchor.x) - rect.width : trigger?.left ?? anchor.x, leftEdge + width - rect.width - 8)),
        top: Math.max(topEdge + 8, side === 'above' ? above - Math.min(rect.height, maxHeight) : below), maxHeight };
      setPosition(prev => JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    } });

  // Serialize mutations across model/effort/tier controls, retaining error and focus.
  const save = (action: () => void | Promise<void>, close = false): Promise<boolean> => {
    if (!present) return Promise.resolve(false);
    savingCount.current++;
    setSaving(true); setError(null);
    const task = queue.current.then(async () => {
      try {
        if (!isLive()) return false;
        await action(); if (close && isLive()) dismiss(); return true;
      }
      catch (e) {
        failures.current++;
        if (isLive()) {
          const p = propsRef.current;
          const model = p.resolvedBinding.model ?? resolveComposerModel(p.resolvedBinding, p.agentStatus, p.providerModels, p.providers)?.id;
          if (model) { selected.current = { runtime: p.resolvedBinding.runtime, provider: (p.catalogCapabilities?.providerModels ?? p.agentStatus?.capabilities.providerModels) ? p.resolvedBinding.provider : undefined, model }; setSelectedKey(modelPickerKey(selected.current)); }
          setError(e instanceof Error ? e.message : 'Couldn’t save selection');
        }
        return false;
      }
      finally { savingCount.current--; if (mounted.current && !savingCount.current) { setSaving(false); setPickedKey(null); } }
    });
    queue.current = task.then(() => {});
    return task;
  };
  useLayoutEffect(() => { if (ultracodePending === props.ultracode?.enabled) setUltracodePending(null); }, [ultracodePending, props.ultracode?.enabled]);
  useLayoutEffect(() => { if (tierPending && tierPending.id === (props.serviceTier ?? null)) setTierPending(null); }, [tierPending, props.serviceTier]);
  const call = async (action: () => void | Promise<void>) => {
    let result: void | Promise<void> = undefined;
    // Rendered before the next call: it goes through the props this one changed.
    flushSync(() => { result = action(); });
    await result;
  };
  const rememberEffort = async (m: PickerModel, level: AgentReasoning) => {
    const next = await saveModelPickerPreferences(scope.base, { effort: { model: identity(m), level } });
    if (isLive()) keepPreferences(next);
  };
  const applyModel = async (m: PickerModel) => {
    const previous = selected.current;
    const changes = modelPickerKey(m) !== modelPickerKey(previous);
    const step = async (action: () => void | Promise<void>) => {
      await call(action);
      if (!isLive()) throw new Error('Model picker changed');
    };
    if (m.runtime !== previous.runtime) await step(() => propsRef.current.onSwitchRuntime(m.runtime));
    if (m.provider && (m.runtime !== previous.runtime || m.provider !== previous.provider)) {
      if (!propsRef.current.onSaveProvider) throw new Error('Provider selection is unavailable');
      await step(() => propsRef.current.onSaveProvider!(m.provider!));
    }
    // The row the binding's default resolves to saves its name when picked: until then the default may change under it.
    if (m.model && (changes || !propsRef.current.resolvedBinding.model)) await step(() => propsRef.current.onSaveModel(m.model));
    selected.current = identity(m);
    if (isLive()) setSelectedKey(modelPickerKey(m));
    const effort = remembered(m);
    if (!effort) return;
    // Back on the chat's own model, the model pick alone drops the queued change and its effort.
    if (changes && effort !== savedEffort(m)) await call(() => propsRef.current.onSaveReasoning(effort));
    await rememberEffort(m, effort);
  };
  const selectModel = (m: PickerModel, close = false) => {
    const key = modelPickerKey(m);
    const pick = ++modelPicks.current;
    awaitedTab.current = null;
    if (inUse && key !== inUseKey) left.current.set(inUse.group.id, { key: inUseKey, effort });
    setHighlight(key);
    if (savingCount.current || key !== selectedKey) setPickedKey(key);
    // Clicks down the rail come faster than saves return: one not yet sent gives way to the newest.
    void save(async () => { if (pick === modelPicks.current) await applyModel(m); }, close);
  };
  /** The model a click on a rail group switches to: the one it had in use before, else its first. */
  const groupPick = (id: string) => {
    const models = usable(rowsOf(id));
    return models.find(m => modelPickerKey(m) === left.current.get(id)?.key) ?? models[0] as PickerModel | undefined;
  };
  useEffect(() => {
    const id = awaitedTab.current;
    if (!id) return;
    const pick = activeTab === id && !searching ? groupPick(id) : undefined;
    if (pick) selectModel(pick);
    else if (activeTab !== id || searching) awaitedTab.current = null;
  }, [activeTab, searching, catalogSignature]);
  // Held arrow keys pick faster than saves return: only the newest one is sent. One for a model whose own save failed is dropped.
  const selectEffort = (m: PickerModel, level: AgentReasoning) => {
    const pick = ++effortPicks.current;
    return save(async () => {
      if (pick !== effortPicks.current || modelPickerKey(selected.current) !== modelPickerKey(m)) return;
      await call(() => propsRef.current.onSaveReasoning(level));
      await rememberEffort(m, level);
    });
  };
  /** Closes once the picks before it are saved; stays open on one that fails, which shows why. */
  const finish = () => {
    const before = failures.current;
    void queue.current.then(() => { if (isLive() && failures.current === before) dismiss(); });
  };
  const focusModel = (m: PickerModel) => { setTab(open => open ?? CURRENT); setHighlight(modelPickerKey(m)); };
  const keyboard = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    keyboardLast.current = true;
    if (isImeComposing(event)) return;
    if ((event.metaKey || event.ctrlKey) && /^[1-5]$/.test(event.key)) {
      const m = slots[Number(event.key) - 1]; const found = m && byKey.get(modelPickerKey(m));
      if (found && found.group.providerInfo?.hasKey !== false) { event.preventDefault(); selectModel(found, true); } return;
    }
    if (event.key === 'Tab') { dismiss(); return; }
    // The slider's own keys move it.
    const onSlider = event.target instanceof HTMLInputElement && event.target.type === 'range';
    if (onSlider && event.key !== 'Enter') return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const at = highlighted ? navigable.indexOf(highlighted) : step > 0 ? -1 : navigable.length;
      let next = navigable[at + step] as PickerModel | undefined;
      if (!next && needle) next = navigable.at(step > 0 ? 0 : -1);
      if (!next) {
        // Past an end the list runs on into the next tab that has models, so the arrows alone reach every one.
        const tabs = [FAVORITES, ...groups.map(g => g.id)];
        for (let i = 1; i <= tabs.length && !next; i++) {
          const id = tabs[(tabs.indexOf(activeTab) + step * i + tabs.length * 2) % tabs.length];
          next = usable(rowsOf(id)).at(step > 0 ? 0 : -1);
          if (next) flushSync(() => setTab(id));
        }
      }
      if (!next) return;
      event.preventDefault();
      const target = next;
      flushSync(() => focusModel(target));
      const row = document.getElementById(rowId(target));
      if (event.target !== searchRef.current) row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (levels.length < 2) return;
      event.preventDefault();
      effortRef.current?.step(event.key === 'ArrowRight' ? 1 : -1);
    } else if (event.key === 'Enter' && (onSlider || event.target === searchRef.current || (event.target as HTMLElement).hasAttribute('data-model-key'))) {
      event.preventDefault();
      // On the model in use there is nothing left to pick.
      if (onSlider || (highlighted && modelPickerKey(highlighted) === inUseKey && (resolvedBinding.model || pickedKey))) finish();
      else if (highlighted) selectModel(highlighted);
    }
  };

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const measure = () => setRailEdges(prev => {
      const next = { top: rail.scrollTop > 1, bottom: rail.scrollTop + rail.clientHeight < rail.scrollHeight - 1 };
      return prev.top === next.top && prev.bottom === next.bottom ? prev : next;
    });
    measure();
    rail.addEventListener('scroll', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(rail);
    return () => { rail.removeEventListener('scroll', measure); observer?.disconnect(); };
  }, [groups.length]);
  // A tab opens on the model in use, also when it is far down a long list.
  useLayoutEffect(() => {
    const list = listRef.current;
    const picked = list?.querySelector<HTMLElement>('[aria-checked="true"]')?.parentElement;
    if (list && picked && picked.offsetTop + picked.offsetHeight > list.clientHeight) list.scrollTop = picked.offsetTop - list.clientHeight / 2;
  }, [activeTab, searching]);

  const pinned = new Set(preferences.pins.map(modelPickerKey));
  const inFavorites = activeTab === FAVORITES && !needle;
  // Rows of several runtimes carry their icons; one runtime's own tab does not repeat it.
  const mixed = inFavorites || !!needle;
  const row = (m: PickerModel) => {
    const key = modelPickerKey(m), name = m.info.label || m.model;
    const slot = inFavorites ? slots.findIndex(s => s && modelPickerKey(s) === key) : -1;
    const hints = [mixed && m.group.label, m.info.imageInput === false && 'No images'].filter(Boolean).join(', ');
    const unavailable = m.group.providerInfo?.hasKey === false;
    return <div className="composer-picker-model" data-highlighted={highlighted && modelPickerKey(highlighted) === key || undefined} key={key}
      onPointerEnter={e => {
        if (e.pointerType === 'touch') return;
        if (unavailable || (keyboardLast.current && e.clientX === pointer.current.x && e.clientY === pointer.current.y)) return;
        focusModel(m);
      }}>
      <CutNameTip name={name}><button type="button" role="menuitemradio" aria-checked={inUseKey === key} aria-label={name} aria-description={hints || undefined} disabled={unavailable}
        id={rowId(m)} data-model-key={key} className="composer-picker-model-select" onFocus={() => focusModel(m)} onClick={() => selectModel(m)}>
        {mixed && <ModelIcon runtime={m.runtime} provider={m.provider} label={m.group.label} />}
        <span className="composer-picker-name"><ModelName info={m.info} /></span>
        {m.info.imageInput === false && <span className="composer-picker-no-images" title="No images" aria-label="No images"><ImageOffIcon size={13} /></span>}
        {props.runningModel && modelPickerKey(props.runningModel) === key && <span role="status" aria-label="Replying with this model" className="composer-picker-running" />}
      </button></CutNameTip>
      <HoverTip label={pinned.has(key) ? `Unpin ${name}` : `Pin ${name}`}>
        <button type="button" className="composer-picker-pin" aria-label={`${pinned.has(key) ? 'Unpin' : 'Pin'} ${name}`}
          aria-pressed={pinned.has(key)} disabled={!m.model || !favoritesReady || favoritesError} onClick={() => void save(async () => {
            const current = prefRef.current.pins;
            const pins = current.some(p => modelPickerKey(p) === key) ? current.filter(p => modelPickerKey(p) !== key) : [...current, identity(m)];
            const next = await saveModelPickerPreferences(scope.base, { pins });
            if (isLive()) keepPreferences(next);
          })}>
          <StarIcon size={14} fill={pinned.has(key) ? 'currentColor' : 'none'} />
        </button>
      </HoverTip>
      <span className="composer-picker-check michi-menu-glyph" aria-hidden="true">{inUseKey === key ? <CheckIcon size={14} />
        : slot >= 0 && <span className="composer-picker-shortcut">⌘{slot + 1}</span>}</span>
    </div>;
  };
  const tiers = props.serviceTier !== undefined && props.onSaveServiceTier ? inUse?.info.serviceTiers ?? [] : [];
  const tierOn = tierPending ? tierPending.id : props.serviceTier;
  const saveTier = (id: string | null) => {
    const pending = { id };
    setTierPending(pending);
    void save(() => propsRef.current.onSaveServiceTier?.(id)).then(ok => { if (!ok) setTierPending(shown => shown === pending ? null : shown); });
  };
  const footer = <div className="composer-picker-footer" role="group" aria-label="Model in use">
    {inUse && <>
      <div className="composer-picker-in-use">
        <ModelIcon runtime={inUse.runtime} provider={inUse.provider} label={inUse.group.label} />
        <span className="composer-picker-name">{tiers.length > 1 ? splitModelLabel(inUse.info.label || inUse.info.id).name : <ModelName info={inUse.info} />}</span>
        {inUse.group.capabilities?.ultracode && props.ultracode && props.onSaveUltracode && <PickerSwitch name="Ultracode" note={ultracodeNote(props.ultracode)}
          checked={ultracodePending ?? props.ultracode.enabled} unavailable={props.ultracode.available === false} onClick={() => {
            const next = !(ultracodePending ?? props.ultracode!.enabled); setUltracodePending(next);
            void save(() => propsRef.current.onSaveUltracode?.(next)).then(ok => { if (!ok) setUltracodePending(null); });
          }} />}
        {tiers.map(tier => <PickerSwitch key={tier.id} name={tier.name} note={tier.description} checked={tierOn === tier.id}
          onClick={() => saveTier(tierOn === tier.id ? null : tier.id)} />)}
      </div>
      {levels.length > 1 ? <EffortSlider ref={effortRef} key={JSON.stringify([inUseKey, levels])} levels={levels} value={effort} disabled={locked} onSelect={level => selectEffort(inUse, level)} />
        : !inUse.group.loading && <p className="composer-picker-no-effort">{levels.length ? REASONING_LABELS[levels[0]] ?? levels[0] : 'No effort levels'}</p>}
    </>}
  </div>;
  const openTab = (id: string) => {
    setTab(id); setQuery(''); setHighlight(inUseKey);
    awaitedTab.current = null;
    // Favorites mixes runtimes, so it only shows its list.
    if (id === FAVORITES || id === (inUse?.group ?? currentGroup)?.id) return;
    const pick = groupPick(id);
    if (pick) selectModel(pick);
    else awaitedTab.current = id;
  };
  const railButton = (id: string, label: string, icon: React.ReactNode, name = label) => <CutNameTip key={id} name={label}>
    <button type="button" aria-label={label} aria-pressed={!needle && activeTab === id} className="composer-picker-rail-button"
      onMouseDown={e => e.preventDefault()} onClick={() => openTab(id)}>{icon}<span className="composer-picker-name">{name}</span></button>
  </CutNameTip>;
  // The line above Pi's providers says whose they are.
  const groupButton = (g: PickerGroup) => railButton(g.id, g.label, <ModelIcon runtime={g.runtime} provider={g.provider} label={g.label} />, g.provider && g.runtime === 'pi' ? g.providerInfo?.label : undefined);
  const piGroups = groups.filter(g => g.runtime === 'pi');
  const skeletons = (label: string, count: number) => <div className="composer-picker-skeletons" aria-label={label}>{Array.from({ length: count }, (_, i) => <span key={i} />)}</div>;
  const retryRow = (text: string, label: string, retry: () => void, detail?: string) => <div className="composer-picker-retry" key={label}>
    <span>{text}</span>
    <HoverTip label={detail ?? label}><button type="button" className="composer-picker-icon" aria-label={label} onClick={retry}><RetryIcon size={14} /></button></HoverTip>
  </div>;
  // The skeletons show a load; only one that drags on says so in words.
  const loadingNote = (waiting?: boolean) => <span role="status" className={waiting ? 'composer-picker-status' : 'sr-only'}>{waiting ? 'Still loading' : 'Loading'}</span>;
  // A stored favorite whose catalog is still on its way holds its place.
  const favoritesKnown = favoritesReady || lastPreferences.has(ownerScope);
  const favoriteRows = favoritesKnown ? slots.flatMap(m => {
    if (!m) return [];
    const found = byKey.get(modelPickerKey(m));
    if (found) return [row(found)];
    return groups.some(g => g.runtime === m.runtime && g.loading) ? [<div className="composer-picker-model" key={modelPickerKey(m)}>{skeletons('Loading model', 1)}</div>] : [];
  }) : [];
  const title = needle ? 'Results' : activeGroup?.label ?? 'Favorites';
  const content = <div className="composer-picker-body" aria-busy={saving} onKeyDown={keyboard}
    onMouseDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()}
    onWheel={() => { keyboardLast.current = false; }}
    onPointerMove={e => {
      if (e.clientX !== pointer.current.x || e.clientY !== pointer.current.y) keyboardLast.current = false;
      pointer.current = { x: e.clientX, y: e.clientY };
    }}>
    <div className="composer-picker-frame">
      <div ref={railRef} className="composer-picker-rail" role="group" aria-label="Model groups" data-fade-top={railEdges.top || undefined} data-fade-bottom={railEdges.bottom || undefined}>
        {railButton(FAVORITES, 'Favorites', <span className="composer-picker-mark"><StarIcon size={16} /></span>)}
        {groups.filter(g => g.runtime !== 'pi').map(groupButton)}
        {/* Pi's providers sit below one line, so they read as one runtime. */}
        {piGroups.length > 0 && <span className="composer-picker-rail-line" />}
        {piGroups.map(groupButton)}
      </div>
      <div className="composer-picker-panel">
        <div className="michi-menu-search"><SearchIcon size={14} aria-hidden="true" className="composer-picker-search-icon" /><input ref={searchRef} type="search" aria-label="Search models" aria-controls={listId} aria-activedescendant={highlighted ? rowId(highlighted) : undefined} placeholder="Search all models" value={query}
          onChange={e => { setQuery(e.target.value); setHighlight(e.target.value.trim() ? '' : inUseKey); }} /></div>
        <div ref={listRef} key={needle ? 'results' : activeTab} id={listId} role="menu" aria-label="Models" className="composer-picker-content"
          onPointerLeave={e => {
            // Nothing is aimed at any more: the highlight goes back to the model in use.
            if (e.pointerType === 'mouse' && !needle) setHighlight(inUseKey);
          }}
          onScroll={e => { const list = e.currentTarget; if (drawnCount < rows.length && list.scrollTop + 2 * list.clientHeight > list.scrollHeight) setDrawn({ list: listKey, count: drawnCount + ROWS_STEP }); }}>
          <section role="group" aria-label={title} data-group={needle ? undefined : activeTab}>
            {!needle && activeGroup?.error && retryRow('Couldn’t load models', `Retry ${activeGroup.label}`, activeGroup.retry, activeGroup.error)}
            {inFavorites && favoritesError && retryRow('Couldn’t load favorites', 'Retry favorites', () => setPreferenceRevision(v => v + 1))}
            {!needle && activeGroup?.providerInfo?.hasKey === false && <p className="composer-picker-status">No API key</p>}
            {inFavorites ? favoriteRows : rows.slice(0, drawnCount).map(row)}
            {inFavorites && !favoritesKnown && skeletons('Loading favorites', 3)}
            {inFavorites && favoritesKnown && !favoriteRows.length && !favoritesError && <p className="composer-picker-status">Pin models to keep them here</p>}
            {!needle && activeGroup?.loading && <>{skeletons(`Loading ${activeGroup.label}`, 2)}{loadingNote(activeGroup.waiting)}</>}
            {!needle && activeGroup && !rows.length && !activeGroup.loading && <p className="composer-picker-status">{activeGroup.error || 'No models available'}</p>}
            {needle && !navigable.length && <p role="status" className="composer-picker-status">No matching models</p>}
            {needle && anyLoading && <p role="status" className="composer-picker-status">Loading</p>}
          </section>
          {needle && groups.filter(g => g.error && !g.models.length).map(g => retryRow(`Couldn’t load ${g.label}`, `Retry ${g.label}`, g.retry, g.error ?? undefined))}
        </div>
        {footer}
      </div>
    </div>
    {error && <div role="alert" className="composer-picker-status composer-picker-error">{error}</div>}
  </div>;
  return <PopoverSurface ref={surfaceRef} menuKind="composer" zIndex={props.zIndex} left={position.left} top={position.top} width={480} maxWidth="calc(100vw - 16px)" maxHeight={position.maxHeight}
    role="dialog" aria-label="Model settings" escapeLayer="over" className="composer-picker" style={{ height: position.maxHeight, overflow: 'hidden' }}>{content}</PopoverSurface>;
}
