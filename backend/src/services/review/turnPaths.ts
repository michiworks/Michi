/**
 * The files an agent turn edited, from the tool calls stored on its assistant message: the same reading
 * as the chat's turn diff receipt (frontend/src/lib/turnDiffReceipt.ts), paths only. Write and edit
 * calls that did not fail or get interrupted count; a path comes from the call's input (path/file_path,
 * or a Codex fileChange's changes[].path), else its detail ("Edit: /x"), output ("… in /x") or title
 * ("Editing x"). Shell commands are not read: what a command did to files is unknown.
 *
 * Returned paths are relative to the workspace root, deduplicated in first-touched order; a path outside
 * the workspace is dropped.
 */

import path from 'node:path';

const SKIPPED_STATUSES = new Set(['error', 'failed', 'interrupted']);
const MAX_TURN_PATHS = 500;

interface StoredToolCall {
  title?: unknown;
  status?: unknown;
  inputJson?: unknown;
  detail?: unknown;
  output?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function mutating(title: string): boolean {
  const t = title.trim().toLowerCase();
  return t === 'write' || t.startsWith('write ') || t.startsWith('writing ') || t === 'edit' || t.startsWith('edit ') || t.startsWith('editing ');
}

function parseInput(tool: StoredToolCall): Record<string, unknown> | null {
  if (typeof tool.inputJson !== 'string' || !tool.inputJson) return null;
  try {
    const parsed: unknown = JSON.parse(tool.inputJson);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function fromOutput(output: unknown): string | null {
  let text = typeof output === 'string' ? output : '';
  if (text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text);
      const first = isRecord(parsed) && Array.isArray(parsed.items) && isRecord(parsed.items[0]) ? parsed.items[0].Text : null;
      text = typeof first === 'string' ? first : '';
    } catch {
      text = '';
    }
  }
  if (!text) return null;
  const created = /(?:File created successfully at|The file)\s*:?\s*([^\s(]+)/i.exec(text);
  if (created) return created[1].trim();
  const replaced = /(?:replaced \d+ occurrence\(s\)|updated successfully).*?\bin\s+(\S+)/i.exec(text);
  return replaced ? replaced[1].replace(/[.)]+$/, '').trim() : null;
}

function touched(tool: StoredToolCall): string[] {
  const input = parseInput(tool);
  const direct = (input ? nonEmpty(input.path) ?? nonEmpty(input.file_path) : null)
    ?? (typeof tool.detail === 'string' ? /^(?:Write|Edit):\s*(.+)$/i.exec(tool.detail)?.[1]?.trim() ?? null : null)
    ?? fromOutput(tool.output)
    ?? (typeof tool.title === 'string' ? /^(?:Editing|Writing)\s+(.+)$/i.exec(tool.title.trim())?.[1]?.trim() ?? null : null);
  if (direct) return [direct];
  if (input && Array.isArray(input.changes)) {
    return input.changes.flatMap((change) => (isRecord(change) && nonEmpty(change.path) ? [nonEmpty(change.path)!] : []));
  }
  return [];
}

/** A tool's path as one relative to `root`, or null when it is outside it. */
export function workspaceRelative(raw: string, root: string): string | null {
  const resolved = path.resolve(root, raw);
  const relative = path.relative(root, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join('/');
}

/** The workspace-relative paths a stored message's tool calls (its `tool_calls` JSON) wrote or edited. */
export function turnEditedPaths(toolCallsJson: string | null | undefined, root: string): string[] {
  if (!toolCallsJson) return [];
  let calls: unknown;
  try {
    calls = JSON.parse(toolCallsJson);
  } catch {
    return [];
  }
  if (!Array.isArray(calls)) return [];
  const seen = new Set<string>();
  for (const call of calls) {
    if (!isRecord(call)) continue;
    const tool = call as StoredToolCall;
    if (SKIPPED_STATUSES.has(String(tool.status ?? '').toLowerCase())) continue;
    if (typeof tool.title !== 'string' || !mutating(tool.title)) continue;
    for (const raw of touched(tool)) {
      const relative = workspaceRelative(raw, root);
      if (relative) seen.add(relative);
      if (seen.size >= MAX_TURN_PATHS) return [...seen];
    }
  }
  return [...seen];
}
