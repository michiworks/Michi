import type { ReactNode } from 'react';
import type { ReviewBrief as Brief, ReviewConfidence } from 'michi-shared';
import { CONFIDENCE_TIP, codeSpans, RISK_LABEL } from './overviewModel';

/** Model-written text: `code` spans in mono, everything as text. */
export function ReadText({ text }: { text: string }) {
  return <>{codeSpans(text).map((part, index) => (part.code ? <code key={index}>{part.text}</code> : <span key={index}>{part.text}</span>))}</>;
}

export function ConfMark({ confidence }: { confidence: ReviewConfidence }) {
  const tip = CONFIDENCE_TIP[confidence];
  return <span className="rvo-conf" data-conf={confidence} role="img" aria-label={tip} title={tip}>{confidence === 'verified' ? '✓' : '≈'}</span>;
}

function SourceChip({ source }: { source: string }) {
  return <span className="rvo-src">{source}</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rvo-brow" role="group" aria-label={label}>
      <div className="rvo-blabel">{label}</div>
      <div className="rvo-bbody">{children}</div>
    </div>
  );
}

function Checks({ items }: { items: { ok: boolean; text: string; note?: string; source?: string }[] }) {
  if (!items.length) return null;
  return (
    <ul className="rvo-checks">
      {items.map((item, index) => (
        <li key={index} className="rvo-check" data-ok={item.ok ? 'true' : 'false'} title={item.note}>
          <span aria-hidden="true">{item.ok ? '✓' : '△'}</span> <ReadText text={item.text} />
          {item.source && <SourceChip source={item.source} />}
        </li>
      ))}
    </ul>
  );
}

export function RiskChip({ level }: { level: Brief['risk']['level'] }) {
  return <span className="rvo-risk" data-level={level}>{RISK_LABEL[level]}</span>;
}

/** The Purpose and Risk rows: all the chat card shows. */
function PurposeRow({ brief }: { brief: Brief }) {
  return (
    <Row label="Purpose">
      <ReadText text={brief.purpose.text} /> <ConfMark confidence={brief.purpose.confidence} />
      {brief.purpose.sources.map((source) => <SourceChip key={source} source={source} />)}
      {brief.asks && <Checks items={brief.asks} />}
    </Row>
  );
}

function RiskRow({ brief }: { brief: Brief }) {
  return (
    <Row label="Risk">
      <RiskChip level={brief.risk.level} /> <ReadText text={brief.risk.text} />
      {brief.risk.rollback && <div className="rvo-bnote">Rollback: <ReadText text={brief.risk.rollback} /></div>}
      {brief.risk.watch && <div className="rvo-bnote">Watch: <ReadText text={brief.risk.watch} /></div>}
    </Row>
  );
}

/**
 * "This change": Purpose, Approach, Behaviour, Impact, Risk, Tests, Description and Focus. `description`
 * is the Description row's slot (an Add to description draft); `onFinding` opens the finding a
 * behaviour row shows.
 */
export function ReviewBriefRows({ brief, description, onFinding }: {
  brief: Brief;
  description?: ReactNode;
  onFinding?: (findingId: string) => void;
}) {
  return (
    <>
      <PurposeRow brief={brief} />
      <Row label="Approach">
        <ReadText text={brief.approach.text} />
        {brief.approach.source && <SourceChip source={brief.approach.source} />}
        {brief.approach.notChosen && <div className="rvo-bnote">Not chosen: <ReadText text={brief.approach.notChosen} /></div>}
      </Row>
      {(brief.behavior.length > 0 || brief.sameBehavior) && (
        <Row label="Behaviour">
          {brief.behavior.length > 0 && (
            <div className="rvo-btable-wrap"><table className="rvo-btable">
              <thead><tr><th scope="col">Input</th><th scope="col">Before</th><th scope="col">After</th></tr></thead>
              <tbody>
                {brief.behavior.map((row, index) => (
                  <tr key={index} data-finding={row.findingId ? 'true' : undefined}>
                    <td className="rvo-mono"><ReadText text={row.input} /></td>
                    <td><ReadText text={row.before} /></td>
                    <td>
                      <ReadText text={row.after} />
                      {row.findingId && onFinding && (
                        <button type="button" className="t-text-btn rvo-inline-btn" onClick={() => onFinding(row.findingId!)}>See finding</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          )}
          {brief.sameBehavior && <div className="rvo-bnote"><ReadText text={brief.sameBehavior} /></div>}
        </Row>
      )}
      {brief.impact.length > 0 && (
        <Row label="Impact">
          <ul className="rvo-blist">
            {brief.impact.map((item, index) => (
              <li key={index}><ConfMark confidence={item.confidence} /><span><ReadText text={item.text} />{item.source && <SourceChip source={item.source} />}</span></li>
            ))}
          </ul>
        </Row>
      )}
      <RiskRow brief={brief} />
      {brief.tests.length > 0 && <Row label="Tests"><Checks items={brief.tests} /></Row>}
      {brief.descriptionGap && (
        <Row label="Description">
          <ReadText text={brief.descriptionGap} />
          {description && <div className="rvo-actions">{description}</div>}
        </Row>
      )}
      {brief.focus && <Row label="Focus"><ReadText text={brief.focus} /></Row>}
    </>
  );
}
