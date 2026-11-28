/** /fanout-review: split a review into parts, review each on its own in parallel, merge the findings. */
export const FANOUT_REVIEW_WORKFLOW = `export const meta = {
  name: 'fanout-review',
  description: 'Splits a review into parts, reviews each part on its own in parallel, then merges the findings into one list',
  whenToUse: 'A change too large for one review: several files, modules or questions to check separately',
  args: { task: 'What to review, and how to split it (files, modules or questions)' },
  agents: {
    planner: { runtime: 'claude' },
    reviewer: { runtime: 'codex' },
    editor: { runtime: 'claude' },
  },
  limits: { tokens: 3000000, wallMin: 90, agents: 14 },
  phases: [
    { title: 'Split', detail: 'Splits the review into parts that can be checked on their own', agents: ['planner'] },
    { title: 'Review', detail: 'Reviews every part at the same time', agents: ['reviewer'] },
    { title: 'Merge', detail: 'Merges the findings into one list, most serious first', agents: ['editor'] },
  ],
}

const PARTS = {
  type: 'object',
  properties: { parts: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 12 } },
  required: ['parts'],
}
const FINDINGS = {
  type: 'object',
  properties: { findings: { type: 'array', items: { type: 'string' } } },
  required: ['findings'],
}

phase('Split')
const plan = await agent(\`Split this review into at most 12 parts that can be checked on their own. Name each part in one line:\\n\${quote(args.task)}\`,
  { role: 'planner', schema: PARTS })
if (!plan) return 'The review could not be split into parts.'

phase('Review')
const reviews = await pipeline(plan.parts, (part) => agent(
  \`Review only this part:\\n\${quote(part)}\\nThe whole review, for context:\\n\${quote(args.task)}\`,
  { role: 'reviewer', schema: FINDINGS, label: part.slice(0, 40) }))

phase('Merge')
return await agent(\`Merge these findings into one list, most serious first, without repeats:\\n\${quote(JSON.stringify(reviews.filter(Boolean)))}\`,
  { role: 'editor' })
`;
