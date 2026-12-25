import './michi.css';

/** Michi's section caption: a small heading (sentence case), mono count. */
export function MichiSectionLabel({
  label,
  count,
}: {
  label: string;
  count?: number;
}) {
  return (
    <div className="michi-section-label">
      <span className="michi-section-label__text">{label}</span>
      {count !== undefined && <span className="michi-section-label__count">{count}</span>}
    </div>
  );
}
