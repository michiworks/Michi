import './ErrorDetails.css';

/** A failure's raw text, closed under "Details" beneath the plain words that say what failed (UX-CT-03). */
export function ErrorDetails({ text, className }: { text?: string | null; className?: string }) {
  const raw = text?.trim();
  if (!raw) return null;
  return (
    <details className={className ? `ui-error-details ${className}` : 'ui-error-details'}>
      <summary>Details</summary>
      <pre className="term-scrollbar">{raw}</pre>
    </details>
  );
}
