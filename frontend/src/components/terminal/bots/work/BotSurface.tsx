import type { ReactNode } from 'react';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { HoverTip } from '../../../ui/Popover';
import { CloseIcon } from '../../icons';
import '../../pages/Settings.css';
import './botSurface.css';

/** The frame of New Bot and a Bot's settings: it fills its cell. New Bot has Close at the right; a phone page's Back is the shell's. */
export function BotSurface({ label, title, onClose, footer, children }: {
  /** Its name for a screen reader. */
  label: string;
  title?: string;
  onClose?: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const phone = usePhoneLayout();
  return (
    <section className="bot-surface" aria-label={label}>
      {(title || (onClose && !phone)) && (
        <header className="bot-surface__head">
          {title && <h1 className="bot-surface__title">{title}</h1>}
          {onClose && !phone && (
            <HoverTip label="Close">
              <button type="button" className="t-icon-btn bot-surface__icon" aria-label="Close" onClick={onClose}><CloseIcon size="lg" /></button>
            </HoverTip>
          )}
        </header>
      )}
      <div className="bot-surface__scroll term-scrollbar"><div className="bot-surface__body">{children}</div></div>
      {footer && <footer className="bot-surface__foot">{footer}</footer>}
    </section>
  );
}
