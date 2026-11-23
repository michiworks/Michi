/** Where an agent definition lives, as the Agent library row and the editor both show it. */
export function ScopeBadge({ scope }: { scope: 'global' | 'workspace' }) {
  return <span style={{ border: '1px solid var(--term-line)', padding: '2px 6px', color: 'var(--term-fg)', fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-2xs)', letterSpacing: 'var(--ls-caps)', textTransform: 'uppercase' }}>{scope}</span>;
}
