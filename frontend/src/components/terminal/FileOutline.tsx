import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { smoothScrollBehavior } from '../../hooks/useReducedMotion';
import './FileOutline.css';

interface Heading {
  text: string;
  depth: 1 | 2;
  element: HTMLElement;
}

/** A heading counts as read once it is this close under the top edge. */
const READING_EDGE = 90;

/** The headings to list: the two highest levels in use, without the document's own title. */
function readHeadings(root: HTMLElement): Heading[] {
  const all = Array.from(root.querySelectorAll<HTMLElement>('.file-markdown :is(h1, h2, h3, h4)'))
    .map((element) => ({ element, level: Number(element.localName[1]), text: element.textContent?.trim() ?? '' }))
    .filter((heading) => heading.text);
  const titles = all.filter((heading) => heading.level === 1);
  const listed = titles.length === 1 ? all.filter((heading) => heading.level > 1) : all;
  const top = Math.min(...listed.map((heading) => heading.level));
  return listed.filter((heading) => heading.level <= top + 1)
    .map(({ element, text, level }) => ({ element, text, depth: level === top ? 1 : 2 }));
}

/**
 * A Markdown file's contents: a tick for each heading at the right edge, the
 * one being read in full ink, and their names over the page for a pointer or
 * the keyboard. In a wide pane the names stand beside the text instead
 * (FileOutline.css).
 */
export default function FileOutline({ rootRef, content }: { rootRef: RefObject<HTMLElement | null>; content: string }) {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [current, setCurrent] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (rootRef.current) setHeadings(readHeadings(rootRef.current));
  }, [rootRef, content]);
  useEffect(() => {
    const root = rootRef.current;
    if (!root || headings.length < 2) return undefined;
    let frame = 0;
    const read = () => {
      frame = 0;
      const edge = root.getBoundingClientRect().top + READING_EDGE;
      let at = 0;
      if (root.scrollTop > 0 && root.scrollTop + root.clientHeight >= root.scrollHeight - 2) at = headings.length - 1;
      else for (let index = 1; index < headings.length && headings[index].element.getBoundingClientRect().top <= edge; index++) at = index;
      setCurrent(at);
    };
    const schedule = () => { frame ||= requestAnimationFrame(read); };
    read();
    root.addEventListener('scroll', schedule, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      root.removeEventListener('scroll', schedule);
    };
  }, [rootRef, headings]);
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  if (headings.length < 2) return null;
  return (
    <nav className="file-outline" aria-label="Contents">
      <div className="file-outline__ticks" aria-hidden="true">
        {headings.map((heading, index) => <span key={index} data-depth={heading.depth} data-current={index === current || undefined} />)}
      </div>
      <div ref={list} className="file-outline__list term-scrollbar">
        {headings.map((heading, index) => (
          <button
            key={index}
            type="button"
            className="file-outline__item"
            data-depth={heading.depth}
            aria-current={index === current ? 'location' : undefined}
            title={heading.text}
            onClick={() => heading.element.scrollIntoView({ block: 'start', behavior: smoothScrollBehavior() })}
          >
            {heading.text}
          </button>
        ))}
      </div>
    </nav>
  );
}
