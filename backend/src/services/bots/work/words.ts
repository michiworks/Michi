import { savedPageSource, type WorkWord } from 'michi-shared';
import { PageWriteError } from '../../pages/core';
import { getPage } from '../../pages/repository';

/** The model sees the location; the conversation still shows the person's original words. */
export function locatedWorkWord(owner: string, word: Pick<WorkWord, 'id' | 'text' | 'on'>): string {
  if (!word.on) return word.text;
  const { on } = word;
  let source: ReturnType<typeof savedPageSource> = null;
  try { source = savedPageSource(getPage(on.pageId, owner)); }
  catch (error) { if (!(error instanceof PageWriteError) || error.status !== 404) throw error; }
  const anchor = on.anchor;
  const place = !anchor ? 'the whole page' : anchor.kind === 'text' ? `quote ${JSON.stringify(anchor.exact)}`
    : anchor.kind === 'element' ? `element ${JSON.stringify(anchor.selector)}, text ${JSON.stringify(anchor.text ?? '')}`
      : `image point (${anchor.x}, ${anchor.y})`;
  return `[Comment ${word.id} on ${JSON.stringify(on.title)}, file ${JSON.stringify(source?.kind === 'file' ? source.path : '')}, ${place}. Use edit_place to change it.]\n${word.text}`;
}

