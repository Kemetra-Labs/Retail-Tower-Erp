/**
 * Refused Ask questions by reason — RTV-85. One count per AI gateway run that a
 * feature's own preflight declined. `feature` is a code-owned feature id;
 * `reason` is that feature's closed refusal code (`unsupported_question`: its
 * word lists could not read the question). NEVER the question, a tenant, a
 * store or a user.
 */
export const METRIC_LABELS: Readonly<Record<string, readonly string[]>> = {
  ai_gateway_decline_total: ["feature", "reason"],
};
