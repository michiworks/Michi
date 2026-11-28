import React from 'react';
import { companionVisibleText } from '../../../state/companion/companionCards';
import { CjkWrap } from '../../ui/CjkWrap';

/**
 * Text the agent or a source wrote (a card, a receipt's reason, Today's
 * "Dismissed by <name> — <reason>"), as it is: plain text, never Markdown or
 * links, with what the screen would not show marked where it is. `wrap`:
 * it wraps onto more lines, so CJK breaks between words (CjkWrap).
 */
export function CompanionVisibleText({ text, wrap = false }: { text: string; wrap?: boolean }) {
  return (
    <>
      {companionVisibleText(text).map((piece, index) => (piece.kind === 'text'
        ? <React.Fragment key={index}>{wrap ? <CjkWrap text={piece.text} /> : piece.text}</React.Fragment>
        : (
          <span key={index} className="companion-hidden-chars" title={`Not shown on screen: ${piece.codePoints.join(' ')}`}>
            ⟨{piece.codePoints.length === 1 ? 'hidden character' : `${piece.codePoints.length} hidden characters`}⟩
          </span>
        )))}
    </>
  );
}
