/** /review-loop: one agent drafts, two others review, it revises until both approve (design §4). */
export const REVIEW_LOOP_WORKFLOW = `export const meta = {
  name: 'review-loop',
  description: 'Claude drafts, Codex and Kiro review; it revises until both approve, up to 3 rounds, then you decide',
  whenToUse: 'A design or change that several models should check before you take it',
  args: { task: 'What to draft' },
  agents: {
    author: { runtime: 'claude', executor: 'thread', context: 'fork' },
    codexRev: { runtime: 'codex' },
    kiroRev: { runtime: 'kiro' },
  },
  uses: ['loop', 'gate'],
  limits: { tokens: 3000000, wallMin: 120, agents: 20 },
  phases: [
    { title: 'Draft', detail: 'Drafts it', agents: ['author'] },
    { title: 'Review', detail: 'Reviews the draft', agents: ['codexRev', 'kiroRev'] },
    { title: 'Revise', detail: 'If either wants changes, revises it and has it reviewed again, up to 3 times', agents: ['author'] },
    { title: 'Decide', detail: 'You decide whether to take it' },
  ],
}

const VERDICT = {
  type: 'object',
  properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}

const author = thread('author')
phase('Draft')
let draft = await author.say(\`Draft this: \${args.task}\`)

await loop({ max: 3, onMax: 'pause' }, async (round) => {
  phase('Review')
  const reviews = (await parallel([
    () => agent(\`Review this draft:\\n\${quote(draft)}\`, { role: 'codexRev', schema: VERDICT, label: \`Codex, round \${round}\` }),
    () => agent(\`Review this draft:\\n\${quote(draft)}\`, { role: 'kiroRev', schema: VERDICT, label: \`Kiro, round \${round}\` }),
  ], { join: 'allSettled', min: 1, waitMin: 10 })).filter(Boolean)
  if (reviews.every((review) => review.verdict === 'APPROVED')) return { done: true }
  phase('Revise')
  draft = await author.say(\`Revise it for these reviews:\\n\${quote(JSON.stringify(reviews))}\`)
})

phase('Decide')
const choice = await gate('The draft is done. Hand it back to you?', { options: ['Hand it back', 'One more round'] })
return choice === 'Hand it back' ? draft : await author.say('Revise it once more: pick its weakest part yourself')
`;
