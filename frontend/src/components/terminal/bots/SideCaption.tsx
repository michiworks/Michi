import { useState } from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { botRouteZoomed, dispatchBotRoute, useBotRoute } from '../../../state/bots/botRoute';
import { useCommandKey } from '../../../state/keymapDisplay';
import { ActionMenu, type ActionMenuEntry } from '../../ui/ActionMenu';
import { HoverTip } from '../../ui/Popover';
import { ChevronLeftIcon, CloseIcon, MaximizeIcon, MinimizeIcon, MoreIcon } from '../icons';

/**
 * The one row over a page to read on the right: Back over another page, its
 * name, and on a desktop ⋯, Zoom and Close. A phone page's Back is the shell's.
 */
export function SideCaption({ title, under, onBack, onClose, onZoom = (on) => dispatchBotRoute({ type: 'zoom', on }), menu }: {
  title: string;
  /** What the page is filed under, in the name's place while the page's own heading is in view. */
  under?: string | null;
  onBack?: () => void;
  onClose: () => void;
  onZoom?: (on: boolean) => void;
  menu?: readonly ActionMenuEntry[];
}) {
  const phone = usePhoneLayout();
  const zoomed = botRouteZoomed(useBotRoute());
  const commandKey = useCommandKey();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const zoom = zoomed ? 'Exit zoom' : 'Zoom';
  return (
    <header className="bot-mode__caption">
      {!phone && onBack && (
        <HoverTip label="Back"><button type="button" className="t-icon-btn" aria-label="Back" onClick={onBack}><ChevronLeftIcon size="lg" /></button></HoverTip>
      )}
      {under ? <span className="bot-mode__under">{under}</span> : <h2 className="bot-mode__name">{title}</h2>}
      {!phone && (
        <div className="bot-mode__actions">
          {!!menu?.length && (
            <HoverTip label="More">
              <button type="button" className="t-icon-btn" aria-label="More" aria-haspopup="menu" aria-expanded={!!anchor}
                onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}><MoreIcon size="lg" /></button>
            </HoverTip>
          )}
          <HoverTip label={zoom} kbd={commandKey('pane.zoom')}>
            <button type="button" className="t-icon-btn bot-mode__zoom" aria-label={zoom}
              onClick={() => onZoom(!zoomed)}>{zoomed ? <MinimizeIcon /> : <MaximizeIcon />}</button>
          </HoverTip>
          <HoverTip label="Close"><button type="button" className="t-icon-btn" aria-label="Close" onClick={onClose}><CloseIcon size="lg" /></button></HoverTip>
        </div>
      )}
      {anchor && menu && <ActionMenu anchor={anchor} label="Page actions" items={menu} onClose={() => setAnchor(null)} />}
    </header>
  );
}
