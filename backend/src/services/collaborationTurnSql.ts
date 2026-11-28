// SQL form of shared/src/collaborationTurn.ts, for the lists that classify a
// conversation by its latest turn (the Spaces Home's sections, Michi's
// conversation source). No database import.

/**
 * The turn `turn` (its user message `input`, its node `node`) is a silent
 * collaboration turn: a thread message's or reply's (isCollaborationInput)
 * that completed without counting as the node's completion. Its finalize
 * counted none because it called no show_to_user and no person steered into
 * it (isSilentCollaborationTurn), so the node's last counted turn is another. A continuation Michi sent
 * (`autoContinue`) that counted none is one too, or left nothing to read.
 * Such a turn calls nobody: no "done", and its reply asks the user nothing.
 */
export function silentCollaborationTurnSql({ turn, input, node }: { turn: string; input: string; node: string }): string {
  const json = `CASE WHEN json_valid(${input}.metadata) THEN ${input}.metadata ELSE '{}' END`;
  const thread = `(json_type(${json},'$.threadMessage.fromNodeId')='text' AND json_extract(${json},'$.threadMessage.fromNodeId')<>''`
    + ` AND json_extract(${json},'$.threadMessage.plan') IS NULL)`;
  const continuation = `json_type(${json},'$.autoContinue')='object'`;
  return `(${turn}.status='completed' AND ${turn}.turn_id IS NOT ${node}.last_completed_turn_id`
    + ` AND json_extract(${json},'$.companionSend') IS NULL AND (${thread} OR ${continuation}))`;
}
