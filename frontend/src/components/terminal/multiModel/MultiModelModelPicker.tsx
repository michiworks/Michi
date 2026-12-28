import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useIsPresent } from 'motion/react';
import { workflowCompareModels, type MultiModelModelPick, type ReadyModelOption, type ReadyModelsDto, type ReadyRuntimeOption, type WorkflowRoleAccess } from 'michi-shared';
import { fetchReadyModels } from '../../../services/api/multiModelRuns';
import { useBackLayer } from '../../../lib/backStack';
import { PopoverSurface } from '../../ui/Popover';
import { pickMenuSide, useAnchoredPosition } from '../../ui/useAnchoredPosition';
import { useMenuEscape } from '../../ui/useMenuEscape';
import { ModelAvatar } from './ModelAvatar';
import './MultiModelModelPicker.css';
import { SkeletonList } from '../../ui/Loading';

/**
 * The multi-model cards' model picker, a popover under the row it replaces
 * a model of (or under "+ Add model"): the runtimes and models ready right
 * now (GET /multi-model/ready-models, the list the agent's list_ready_models
 * reads), grouped by runtime with providers as sub-groups. Each option says
 * whether it is this row's model, another row's (not pickable), or ready.
 */

type ReadyModelsState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; dto: ReadyModelsDto };

/** The ready models of one card, fetched on the first `load` and kept for the card's lifetime. */
export function useReadyModels(backendConnectionId: string, workspaceId: string): { state: ReadyModelsState | null; load: () => void } {
  const [state, setState] = useState<ReadyModelsState | null>(null);
  const statusRef = useRef<ReadyModelsState['status'] | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  useEffect(() => () => abortRef.current?.abort(), []);
  const load = useCallback(() => {
    if (statusRef.current === 'loading' || statusRef.current === 'ready') return;
    const controller = new AbortController();
    abortRef.current = controller;
    const settle = (next: ReadyModelsState) => {
      if (controller.signal.aborted) return;
      statusRef.current = next.status;
      setState(next);
    };
    settle({ status: 'loading' });
    fetchReadyModels(backendConnectionId, workspaceId, controller.signal).then(
      (dto) => settle({ status: 'ready', dto }),
      () => settle({ status: 'error' }),
    );
  }, [backendConnectionId, workspaceId]);
  return { state, load };
}

/**
 * A pick as the backend resolves it: no provider is the runtime's default
 * provider, and no model is the default model where the list says which one
 * that is (the runtime's, or its default provider's).
 */
function resolvedPick(pick: MultiModelModelPick, dto: ReadyModelsDto): MultiModelModelPick {
  const runtime = dto.runtimes.find((option) => option.runtimeId === pick.runtimeId);
  if (!runtime) return pick;
  const providerId = runtime.providers ? pick.providerId ?? runtime.defaultProviderId : null;
  const modelId = pick.modelId ?? (providerId === runtime.defaultProviderId ? runtime.defaultModelId : null);
  return { runtimeId: pick.runtimeId, providerId, modelId };
}

function samePick(a: MultiModelModelPick, b: MultiModelModelPick, dto: ReadyModelsDto): boolean {
  const x = resolvedPick(a, dto);
  const y = resolvedPick(b, dto);
  return x.runtimeId === y.runtimeId && (x.providerId ?? null) === (y.providerId ?? null) && (x.modelId ?? null) === (y.modelId ?? null);
}

interface PickerGroup {
  key: string;
  runtime: ReadyRuntimeOption;
  /** The runtime's first group carries its heading. */
  first: boolean;
  provider?: string;
  options: Array<{ pick: MultiModelModelPick; label: string }>;
}

/**
 * A list that failed or timed out is empty; its default is then the only pick
 * the backend accepts. The runtime's default model belongs to its default
 * provider: another provider offers its own default, which only the backend
 * knows ("Default model").
 */
function optionsOf(runtime: ReadyRuntimeOption, providerId: string | null, models: readonly ReadyModelOption[]): PickerGroup['options'] {
  if (models.length === 0) {
    const modelId = providerId === null || providerId === runtime.defaultProviderId ? runtime.defaultModelId : null;
    return [{ pick: { runtimeId: runtime.runtimeId, providerId, modelId }, label: modelId ?? 'Default model' }];
  }
  return models.map((model) => ({ pick: { runtimeId: runtime.runtimeId, providerId, modelId: model.modelId }, label: model.label }));
}

function groupsOf(dto: ReadyModelsDto): PickerGroup[] {
  return dto.runtimes.flatMap((runtime): PickerGroup[] => {
    if (!runtime.providers) return [{ key: runtime.runtimeId, runtime, first: true, options: optionsOf(runtime, null, runtime.models) }];
    return runtime.providers.map((provider, index) => ({
      key: `${runtime.runtimeId}/${provider.providerId}`,
      runtime,
      first: index === 0,
      provider: provider.label,
      options: optionsOf(runtime, provider.providerId, provider.models),
    }));
  });
}

const OPTION_SELECTOR = 'button.mm-picker__opt:not(:disabled)';
const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';
const GAP = 4;
const PAD = 8;
/** Its list scrolls past this height. */
const MAX_HEIGHT = 300;
/** However little room its side has, this much of the list shows. */
const MIN_HEIGHT = 80;
/** As wide as its row, within the widths Michi's menus take. */
const MIN_WIDTH = 240;
const MAX_WIDTH = 480;

/** The card a row is in. */
const CARD = 'article, .seat-ground';

/** The toggle that opened the picker: its card's expanded one, else the control that had the focus. */
function openerIn(anchor: HTMLElement): HTMLElement | null {
  const toggle = (anchor.closest(CARD) ?? anchor).querySelector<HTMLElement>('[data-picker-toggle][aria-expanded="true"]');
  if (toggle) return toggle;
  const active = document.activeElement;
  return active instanceof HTMLElement && active !== document.body ? active : null;
}

/** The row and what holds it, up to its card or the modal it sits in (the drawer). */
function ancestorsOf(anchor: HTMLElement): HTMLElement[] {
  const scope = anchor.closest<HTMLElement>('[aria-modal="true"]') ?? anchor.closest<HTMLElement>(CARD) ?? anchor;
  const ancestors: HTMLElement[] = [];
  for (let at: HTMLElement | null = anchor; at; at = at.parentElement) {
    ancestors.push(at);
    if (at === scope) break;
  }
  return ancestors;
}

/**
 * Back to the opener, or (disabled while the pick is sent, or gone with the
 * row it fixed) to the first control left around where the picker hung.
 */
function focusBack(opener: HTMLElement | null, ancestors: readonly HTMLElement[]) {
  if (opener?.isConnected && !(opener as HTMLButtonElement).disabled) {
    opener.focus({ preventScroll: true });
    return;
  }
  for (const ancestor of ancestors) {
    if (!ancestor.isConnected) continue;
    const target = ancestor.querySelector<HTMLElement>(FOCUSABLE) ?? (ancestor.hasAttribute('tabindex') ? ancestor : null);
    if (target) {
      target.focus({ preventScroll: true });
      return;
    }
  }
}

interface Place { left: number; top: number; width: number; maxHeight: number }

/**
 * Hung under `anchor`, the row whose toggle (`data-picker-toggle`,
 * `aria-expanded`) opened it, as wide as the row, above it when the room
 * below runs out, and following it as the chat or drawer scrolls. Esc, a
 * press outside it, Tab and the phone's Back close it, like every popover;
 * focus goes to the current or first option once the list is there, and
 * back to the toggle when it closes. Callers render it inside
 * <AnimatePresence> (MenuPresence) so that it fades out.
 */
export function MultiModelModelPicker({ anchor, through, title, ready, workflowAccess, onLoad, current, taken, onPick, onClose }: {
  anchor: HTMLElement;
  /** What ends below the anchor and belongs to it (a seat's foot): the picker hangs under that. */
  through?: HTMLElement | null;
  /** "Replace Codex · GPT-6.1 Sol" or "Add a model". */
  title: string;
  ready: ReadyModelsState | null;
  workflowAccess?: WorkflowRoleAccess;
  /** Fetch the list (on open, and from Retry after a failure). */
  onLoad: () => void;
  /** The row's own model, when replacing. */
  current?: MultiModelModelPick;
  /** The other live rows' models. */
  taken: readonly MultiModelModelPick[];
  onPick: (pick: MultiModelModelPick) => void;
  onClose: () => void;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Inside the caller's <AnimatePresence> a closed picker fades out for a
  // moment (PopoverSurface); meanwhile it takes no keys, presses or Back.
  const present = useIsPresent();
  const presentRef = useRef(present);
  presentRef.current = present;
  const back = useRef<{ opener: HTMLElement | null; ancestors: HTMLElement[] }>({ opener: null, ancestors: [] });
  const returnFocus = useCallback(() => focusBack(back.current.opener, back.current.ancestors), []);
  const status = ready?.status;

  useEffect(() => { onLoad(); }, [onLoad]);
  useBackLayer(present, { back: () => closeRef.current() });
  useMenuEscape(present, () => {
    returnFocus();
    closeRef.current();
  });

  useAnchoredPosition({ anchor, surfaceRef, dependencies: [status], measure: () => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const row = anchor.getBoundingClientRect();
    const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, row.width), innerWidth - 2 * PAD);
    // Layout sizes, which the growth's scale leaves alone: the whole list and its border.
    const wanted = Math.min(MAX_HEIGHT, surface.scrollHeight + surface.offsetHeight - surface.clientHeight);
    const bottom = through?.isConnected ? through.getBoundingClientRect().bottom : row.bottom;
    const belowSpace = innerHeight - bottom - GAP - PAD;
    const aboveSpace = row.top - GAP - PAD;
    const below = pickMenuSide({ aboveSpace, belowSpace, wanted, preferBelow: true }) === 'below';
    const maxHeight = Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, below ? belowSpace : aboveSpace));
    const next: Place = {
      left: Math.max(PAD, Math.min(innerWidth - width - PAD, row.left)),
      top: below ? bottom + GAP : row.top - GAP - Math.min(wanted, maxHeight),
      width,
      maxHeight,
    };
    setPlace((prev) => (prev && prev.left === next.left && prev.top === next.top && prev.width === next.width && prev.maxHeight === next.maxHeight ? prev : next));
  } });

  // Before the list takes the focus (the effect below): what to give it back to.
  useEffect(() => {
    if (!present) return;
    const surface = surfaceRef.current;
    back.current = { opener: openerIn(anchor), ancestors: ancestorsOf(anchor) };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      // The toggle closes it itself.
      if (!target || surface?.contains(target) || back.current.opener?.contains(target)) return;
      closeRef.current();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      // Closed (fading out, or gone), not React rehearsing an unmount
      // (StrictMode): the focus goes back unless it went somewhere on purpose.
      if (presentRef.current && surface?.isConnected) return;
      const active = document.activeElement;
      if (!active || active === document.body || surface?.contains(active)) returnFocus();
    };
    // Armed once per opening: an open picker's row does not change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [present]);

  // The current or first option once the list is there (Retry if it failed);
  // while it loads, the focus stays on the toggle. Not once it moved elsewhere.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!present || !surface) return;
    const active = document.activeElement;
    if (active && active !== document.body && active !== back.current.opener && !surface.contains(active)) return;
    (surface.querySelector<HTMLElement>(`${OPTION_SELECTOR}.is-current`) ?? surface.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
  }, [present, status]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      // Out of the list, it goes on from its toggle, as if the list sat right after it.
      returnFocus();
      onClose();
      return;
    }
    // Keys typed here are the picker's: the page's shortcuts never see them.
    event.stopPropagation();
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const options = [...(surfaceRef.current?.querySelectorAll<HTMLButtonElement>(OPTION_SELECTOR) ?? [])];
    if (options.length === 0) return;
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'ArrowDown' ? (at + 1) % options.length : (at <= 0 ? options.length - 1 : at - 1);
    options[next].focus();
  };

  return (
    <PopoverSurface
      ref={surfaceRef}
      menuKind="context"
      role="dialog"
      aria-label={`${title} · ready models only`}
      escapeLayer="over"
      className="mm-picker"
      left={place?.left ?? 0}
      top={place?.top ?? 0}
      width={place?.width ?? MIN_WIDTH}
      maxHeight={place?.maxHeight ?? MAX_HEIGHT}
      // A portal's events still bubble through the card: its clicks are no card's.
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div onKeyDown={onKeyDown}>
        <div className="michi-menu-section">{title} · ready models only</div>
        <div className="michi-menu-divider" />
        {(!ready || ready.status === 'loading') && <SkeletonList label="Loading ready models…" />}
        {ready?.status === 'error' && (
          <div className="mm-picker__state" role="alert">
            Couldn&apos;t load the ready models
            <button type="button" className="t-text-btn" onClick={onLoad}>Retry</button>
          </div>
        )}
        {ready?.status === 'ready' && groupsOf(workflowAccess ? workflowCompareModels(ready.dto, workflowAccess) : ready.dto).map((group) => (
          <div key={group.key} role="group" aria-label={group.provider ? `${group.runtime.label} · ${group.provider}` : group.runtime.label}>
            {group.first && <div className="michi-menu-section mm-picker__runtime">{group.runtime.label}</div>}
            {group.provider && <div className="michi-menu-section mm-picker__provider">{group.provider}</div>}
            {group.options.map((option) => {
              const isCurrent = !!current && samePick(option.pick, current, ready.dto);
              const inPlan = !isCurrent && taken.some((pick) => samePick(option.pick, pick, ready.dto));
              return (
                <button
                  key={`${option.pick.providerId ?? ''}/${option.pick.modelId ?? ''}`}
                  type="button"
                  className={isCurrent ? 'ui-menu-item mm-picker__opt is-current' : 'ui-menu-item mm-picker__opt'}
                  disabled={inPlan}
                  onClick={() => (isCurrent ? onClose() : onPick(option.pick))}
                >
                  <ModelAvatar small runtimeId={option.pick.runtimeId} label={group.runtime.label} />
                  <span className="michi-menu-label">{option.label}</span>
                  <span className="mm-picker__status">{isCurrent ? 'Current' : inPlan ? 'In the plan' : 'Ready'}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </PopoverSurface>
  );
}
