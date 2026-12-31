import { useRef } from 'react';
import type { BotMadePage } from 'michi-shared';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { useSeenOnScreen } from '../../../../hooks/useSeenOnScreen';
import { filePreviewKind } from '../../../../lib/filePreviewKind';
import { NativePreview } from '../../pageview/NativePreview';
import { PageKindGlyph } from '../../pageview/PageKindGlyph';
import { ResourceBody, useResourceText } from '../../pageview/ResourceBody';
import { hasPreview, madePageKind } from './madeKind';
import './made.css';

interface ShotProps { page: BotMadePage; onMissing: (missing: boolean) => void }

/** A page a Bot made, small, in a row. Nothing is read, and no HTML page runs, before the row is on screen. */
export function MadeThumb({ page, onMissing }: ShotProps) {
  const root = useRef<HTMLSpanElement>(null);
  const seen = useSeenOnScreen(root, true);
  return (
    <span ref={root} className="made-thumb" aria-hidden="true" inert>
      <span className="made-thumb__glyph"><PageKindGlyph kind={madePageKind(page.file)} size="lg" /></span>
      {seen && hasPreview(page) && <span className="made-thumb__shot"><MadeShot page={page} onMissing={onMissing} /></span>}
    </span>
  );
}

/** Its content as the box around it sizes it. */
export function MadeShot({ page: { id, workspaceId, file }, onMissing }: ShotProps) {
  if (!file) return <NativePreview key={id} entry={{ id, workspaceId }} backendConnectionId={entityConnectionId(id)} />;
  if (filePreviewKind(file) === 'text') return <TextShot key={file} workspaceId={workspaceId} file={file} />;
  return <ResourceBody key={file} workspaceId={workspaceId} source={{ kind: 'file', path: file }} mode="thumb" onMissing={onMissing} />;
}

const LINES = 14;
const COLUMNS = 6;

/** The cells of a line of CSV; one that a quoted line break splits only shows here cut. */
const cellsOf = (line: string, by: string) =>
  [...line.matchAll(new RegExp(`(?:^|${by})(?:"((?:[^"]|"")*)"|([^${by}]*))`, 'g'))].slice(0, COLUMNS).map(([, quoted, plain]) => (quoted ?? plain ?? '').replaceAll('""', '"'));

function TextShot({ workspaceId, file }: { workspaceId: string; file: string }) {
  const text = useResourceText(workspaceId, file, true);
  if (text.kind !== 'ready') return null;
  const lines = text.text.slice(0, 4_000).split(/\r?\n/).filter((line) => line.trim()).slice(0, LINES);
  const by = /\.csv$/i.test(file) ? ',' : /\.tsv$/i.test(file) ? '\t' : null;
  if (!by) return <pre className="made-text">{lines.join('\n')}</pre>;
  return <table className="made-text"><tbody>{lines.map((line, i) => <tr key={i}>{cellsOf(line, by).map((cell, j) => <td key={j}>{cell}</td>)}</tr>)}</tbody></table>;
}
