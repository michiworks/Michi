// Design §4's review loop plus a pipeline, now() and random(): the runner tests' realistic template.
export const meta = {
  name: 'review-loop',
  description: 'Claude drafts a design, Codex and Kiro review it until both approve, then each module gets a note',
  whenToUse: 'designs or changes that several models should check',
  args: { task: 'what to do', modules: 'modules to cover' },
  agents: {
    author:   { profile: 'deep', access: 'write', executor: 'thread', context: 'fork' },
    codexRev: { runtime: 'codex', model: 'openai.gpt-6.1-sol', effort: 'xhigh', tier: 'ultrafast', access: 'read-only' },
    kiroRev:  { taskClass: 'review', access: 'read-only' },
    worker:   { taskClass: 'implement' },
  },
  uses: ['loop', 'gate'],
  limits: { tokens: 3000000, wallMin: 120, agents: 30 },
  phases: [
    { title: 'Draft',  detail: 'drafts the design', agents: ['author'] },
    { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev'] },
    { title: 'Revise', detail: 'If either wants changes, revises and goes back to 2, up to 3 times', agents: ['author'] },
    { title: 'Notes',  detail: 'one implementation note per module', agents: ['worker'] },
    { title: 'Decide', detail: 'You decide whether to take it' },
  ],
}

const VERDICT = {
  type: 'object',
  properties: { verdict: { enum: ['APPROVED', 'CHANGES_REQUESTED'] }, findings: { type: 'array', items: { type: 'string' } } },
  required: ['verdict'],
}

const startedAt = now()
const author = thread('author')
phase('Draft')
let draft = await author.say(`Write a design for: ${args.task}`, { label: 'Draft v1' })

const rounds = await loop({ max: 3, onMax: 'pause' }, async (round) => {
  phase('Review')
  const reviews = (await parallel([
    () => agent(`Review this design:\n${quote(draft, { from: 'author' })}`, { role: 'codexRev', schema: VERDICT, label: `codex round ${round}` }),
    () => agent(`Review this design:\n${quote(draft, { from: 'author' })}`, { role: 'kiroRev', schema: VERDICT, label: `kiro round ${round}` }),
  ], { join: 'allSettled' })).filter(Boolean)
  log(`Round ${round}: ${reviews.map((r) => r.verdict).join(', ')}`)
  if (reviews.every((r) => r.verdict === 'APPROVED')) return { done: true, round }
  phase('Revise')
  draft = await author.say(`Revise per the reviews:\n${quote(JSON.stringify(reviews))}`, { label: `Draft v${round + 1}` })
})

phase('Notes')
const notes = await pipeline(args.modules,
  (mod) => agent(`Outline the change to ${mod} for:\n${quote(draft)}`, { role: 'worker', label: `outline ${mod}` }),
  (outline, mod) => agent(`Check this outline of ${mod} against the design:\n${quote(outline)}`, { role: 'kiroRev', schema: VERDICT, label: `check ${mod}` }),
)

phase('Decide')
const choice = await gate('The design is final. Hand it back?', { options: ['Hand back', 'One more round'] })
const tag = Math.floor(random() * 1e6)
const result = choice === 'Hand back' ? draft : await author.say('One more round: pick the weakest part yourself')
return { rounds: rounds && rounds.round, notes: notes.map((n) => n && n.verdict), chars: result.length, tag, elapsed: now() - startedAt }
