/** Only these three tool arguments can pass a permission gate without a prompt.
 * The Run bridge checks the spawning parent and live interaction at dispatch. */
export function isAddressedPermissionReply(input: unknown): boolean {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const reply = input as Record<string, unknown>;
  return Object.keys(reply).length === 3
    && ['runId', 'interactionId', 'text'].every((key) => Object.hasOwn(reply, key))
    && exactId(reply.runId) && exactId(reply.interactionId)
    && (reply.text === 'allow' || reply.text === 'deny');
}

function exactId(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/** Old clients used interactionId only to answer a tool permission. A task answer uses text alone. */
export function hasRunInteractionId(input: unknown): boolean {
  return input !== null && typeof input === 'object' && !Array.isArray(input) && Object.hasOwn(input, 'interactionId');
}
