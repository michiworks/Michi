import type { HomeGreeting as Greeting } from 'michi-shared';
import { CjkWrap } from '../../ui/CjkWrap';
import { TemporaryChatGlyph } from '../TemporaryChat';
import { LineSwap } from '../agentBlockMotion';
import '../content/home/michiHome.css';
import './homeCards.css';

/**
 * The greeting (Michi's latest line or the time of day, Q45) and its second
 * line when it has one. No date line above it, on the desktop or the phone
 * (owner 2026-12-23). While Home loads, bars stand where a greeting goes.
 */
export function HomeGreeting({ greeting, pending = false }: { greeting: Greeting | null; pending?: boolean }) {
  return (
    <div className="michi-home-hero home-greeting">
      {pending ? (
        <div className="home-greeting__skeleton" aria-hidden="true"><span /><span /><span /></div>
      ) : greeting && (
        <h1 className="home-greeting__text">
          <LineSwap k={greeting.text} rest className="home-greeting__swap">
            <CjkWrap text={greeting.text} />
          </LineSwap>
          {greeting.detail && <small className="home-greeting__detail"><CjkWrap text={greeting.detail} /></small>}
        </h1>
      )}
    </div>
  );
}

/** Home while its temporary-chat switch is on: what the chat it starts will and won't do. */
export function TemporaryChatGreeting() {
  return (
    <div className="michi-home-hero home-greeting home-greeting--temporary">
      <div className="michi-home-eyebrow home-greeting__eyebrow-mark">
        <TemporaryChatGlyph size={13} />
        <span>Temporary chat</span>
      </div>
      <h1 className="home-greeting__text">
        Nothing here goes into memory.
      </h1>
      <p className="home-greeting__detail">
        Memory is off here, and other chats can’t read it. This can’t be changed after you send.
      </p>
    </div>
  );
}
