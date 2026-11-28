/** /triage-then-fix: find the cause read-only, fix it in a worktree, review the fix, ask the user. */
export const TRIAGE_THEN_FIX_WORKFLOW = `export const meta = {
  name: 'triage-then-fix',
  description: 'Finds the cause of a problem without changing anything, fixes it in a worktree, has the fix reviewed, then asks you',
  whenToUse: 'A bug or failing test whose cause is not known yet',
  args: { task: 'The problem: what fails, and how to see it' },
  agents: {
    triager: { runtime: 'claude' },
    fixer: { runtime: 'codex', access: 'write' },
    reviewer: { runtime: 'kiro' },
  },
  uses: ['gate'],
  limits: { tokens: 2000000, wallMin: 90, agents: 6 },
  phases: [
    { title: 'Triage', detail: 'Finds the cause without changing anything', agents: ['triager'] },
    { title: 'Fix', detail: 'If the cause is clear, fixes it in a worktree', agents: ['fixer'] },
    { title: 'Review', detail: 'Reviews the fix', agents: ['reviewer'] },
    { title: 'Decide', detail: 'You decide whether to keep the fix' },
  ],
}

const TRIAGE = {
  type: 'object',
  properties: { cause: { type: 'string' }, fixable: { type: 'boolean' }, plan: { type: 'string' } },
  required: ['cause', 'fixable'],
}
const VERDICT = {
  type: 'object',
  properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}

phase('Triage')
const triage = await agent(\`Find the cause of this problem. Change nothing:\\n\${quote(args.task)}\`, { role: 'triager', schema: TRIAGE })
if (!triage) return 'The triage did not finish.'
if (!triage.fixable) return \`Cause: \${triage.cause}. No fix was tried.\`

phase('Fix')
const fix = await agent(\`Fix this problem, and say what you changed:\\n\${quote(args.task)}\\nIts cause:\\n\${quote(triage.cause)}\\nThe plan:\\n\${quote(triage.plan ?? '')}\`,
  { role: 'fixer' })
if (!fix) return \`Cause: \${triage.cause}. The fix did not finish.\`

phase('Review')
const review = await agent(\`Review this fix of the problem below:\\n\${quote(fix)}\\nThe problem:\\n\${quote(args.task)}\`,
  { role: 'reviewer', schema: VERDICT })

phase('Decide')
const choice = await gate(\`Keep the fix? The review says \${review ? review.verdict : 'nothing'}.\`, { options: ['Keep it', 'Discard it'] })
return { cause: triage.cause, fix, review, kept: choice === 'Keep it' }
`;
