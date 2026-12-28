import React, { useLayoutEffect, useRef, useState } from 'react';

/** The task as the person's own message; past six lines it is cut, with Show all. */
export function TaskBubble({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element || open) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="bgw-task" data-testid="background-work-task">
      <div ref={box} className="bgw-task__text" data-open={open || undefined}>{text}</div>
      {(cut || open) && <button type="button" className="bgw-task__more" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{open ? 'Show less' : 'Show all'}</button>}
    </div>
  );
}
