import { GhostIcon, type IconSize } from './icons';
import './temporaryChat.css';

/**
 * The temporary chat's ghost (ChatNodeState.temporary): before its title in
 * the sidebar and wherever its pane is named, and on Home's switch.
 * Decorative: what names the chat says "temporary chat" itself.
 */
export function TemporaryChatGlyph({ size, inline = false, filled = false }: {
  size?: IconSize;
  /** Before plain title text rather than in a flex row. */
  inline?: boolean;
  /** Solid, for the phone's top bar of solid glyphs. */
  filled?: boolean;
}) {
  const className = inline ? 'temporary-chat-mark temporary-chat-mark--inline' : 'temporary-chat-mark';
  return (
    <GhostIcon size={size} filled={filled} data-temporary-chat-mark="" className={className} />
  );
}

/**
 * One line at the top of a temporary chat's pane, as wide as its composer.
 * Nothing to close or change: a chat is temporary from its first message on.
 */
export function TemporaryChatNote({ contentMaxWidth }: { contentMaxWidth: number | null }) {
  return (
    <div className="temporary-chat-note" role="note">
      <div className="temporary-chat-note__body" style={contentMaxWidth != null ? { maxWidth: contentMaxWidth } : undefined}>
        <TemporaryChatGlyph />
        <p className="temporary-chat-note__text">
          <strong>Temporary chat</strong>{' '}
          <span className="temporary-chat-note__detail">· Memory is off here, and other chats can’t read it.</span>
        </p>
      </div>
    </div>
  );
}
