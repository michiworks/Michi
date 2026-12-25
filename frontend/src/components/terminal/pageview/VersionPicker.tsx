/**
 * The versions of a place a Bot changed (docs/features/bots.md, E4): each way
 * it wrote it and how it was before. Pointing at one, or reaching it with the
 * arrow keys, shows it on the page; a click or Enter puts it in the file.
 */
import { useEffect, useRef } from 'react';
import type { WorkEdit } from 'michi-shared';
import { CheckIcon } from '../icons';
import type { EditVersions } from './useEditPreview';

/** What a changed place's mark says: which of its versions the file has. One way of writing it is no choice: a check. */
export function VersionMark({ edit }: { edit: WorkEdit }) {
  if (edit.picked === -1) return <>Before</>;
  return edit.versions.length > 1 ? <>{edit.picked + 1}/{edit.versions.length}</> : <CheckIcon size="sm" />;
}

export function versionWords(edit: WorkEdit): string {
  if (edit.picked === -1) return 'Before';
  return edit.versions.length > 1 ? `Version ${edit.picked + 1} of ${edit.versions.length}` : 'Changed';
}

export function VersionPicker({ edit, label, versions, autoFocus = false }: {
  edit: WorkEdit;
  /** What the choice is about: the comment, or the place. */
  label: string;
  versions: EditVersions;
  autoFocus?: boolean;
}) {
  const { preview, pick, failures } = versions;
  const group = useRef<HTMLDivElement>(null);
  const options = [...(edit.names ?? ['After']).map((text, version) => ({ text, version })), { text: 'Before', version: -1 }];
  // What is tried goes with the picker.
  useEffect(() => () => preview(null), [preview]);
  useEffect(() => {
    if (autoFocus) group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [autoFocus]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const radios = [...group.current!.querySelectorAll<HTMLElement>('[role="radio"]')];
    radios[(radios.indexOf(document.activeElement as HTMLElement) + step + radios.length) % radios.length]?.focus();
  };
  const failed = failures.get(edit.id);
  return (
    <>
      <div ref={group} role="radiogroup" aria-label={label} className="pv-versions" onKeyDown={onKeyDown} onPointerLeave={() => preview(null)}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) preview(null); }}>
        {options.map(({ text, version }) => {
          const at = { editId: edit.id, version };
          return (
            <button key={version} type="button" role="radio" aria-checked={edit.picked === version} tabIndex={edit.picked === version ? 0 : -1}
              className="pv-version" data-before={version === -1 || undefined} title={text.length > 60 ? text : undefined}
              onFocus={() => preview(at)} onPointerEnter={(event) => { if (event.pointerType !== 'touch') preview(at); }} onClick={() => pick(edit, version)}>
              <span>{text}</span>
            </button>
          );
        })}
      </div>
      {failed && <p className="pv-field__failure pv-versions__failure" role="alert">{failed}</p>}
    </>
  );
}
