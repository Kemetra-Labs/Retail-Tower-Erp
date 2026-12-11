import { requestIdStringOf } from "@/lib/backend-envelope";
import {
  type PublishTenantBody,
  type TenantCashVariancePolicy,
  consolePublishTenantCashVariancePolicy,
} from "@/lib/cash-variance-policy-queries";
import { type PublishOutcome, classifyPublishOutcome } from "@/lib/cashPolicyLogic";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import { type ReadResult, keepsKey, policyKeys } from "@/lib/useCashPolicy";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

/**
 * RT-1792 (O3) the tenant default publish in VNext (RT-1749 D10-A). It sends the classic request
 * (`consolePublishTenantCashVariancePolicy`, the same body and `Idempotency-Key`), classifies the
 * answer with the classic `classifyPublishOutcome`, and writes the cache as classic does (the 201
 * read replaces the cached read; the revisions and every cached store read are read again).
 *
 * Two things differ, both on purpose:
 * - A 429 is VNext's own outcome (`rate-limited`), shown with the shared rate-limit window. Classic
 *   folds it into a generic failure and drops its key; here the key is kept, so the next Send of the
 *   same body after the window replays rather than writes twice. Classic `keepsKey` is unchanged.
 * - The attempt is held per query client and tenant, outside the sheet: closing and reopening the
 *   sheet (or Back) after an unclear answer resends the same key for the same body.
 */
export type PublishAnswer =
  | PublishOutcome
  | { kind: "rate-limited"; requestId?: string }
  /** A 5xx or no answer at all: the change may have applied; the next Send replays the key. */
  | { kind: "unknown"; requestId?: string };

const attemptsByClient = new WeakMap<QueryClient, Map<string, KeyedAttempt>>();

function heldFor(qc: QueryClient): Map<string, KeyedAttempt> {
  let held = attemptsByClient.get(qc);
  if (!held) {
    held = new Map();
    attemptsByClient.set(qc, held);
  }
  return held;
}

/** Nothing reached the server's verdict (offline, aborted): the key stays for the same body. */
const NOT_SENT: PublishAnswer = { kind: "unknown" };

export function usePolicyPublish(tenantId: string): {
  submit: (body: PublishTenantBody) => Promise<PublishAnswer | undefined>;
  pending: boolean;
} {
  const qc = useQueryClient();
  const [pending, setPending] = useState(false);
  // A second click lands before `pending` re-renders: only one request leaves.
  const sending = useRef(false);
  const slot = `${tenantId}:policy-publish`;

  function saved(data: TenantCashVariancePolicy): void {
    const next: ReadResult<TenantCashVariancePolicy> = { kind: "ok", data };
    qc.setQueryData(policyKeys.tenant({ tenantId }), next);
    void qc.invalidateQueries({ queryKey: policyKeys.tenantRevisions({ tenantId }) });
    void qc.invalidateQueries({ queryKey: policyKeys.allStores });
  }

  async function once(body: PublishTenantBody): Promise<PublishAnswer | "again"> {
    const held = heldFor(qc);
    const attempt = reuseOrNewKey(held.get(slot), JSON.stringify(body));
    held.set(slot, attempt);
    let res: Awaited<ReturnType<typeof consolePublishTenantCashVariancePolicy>>;
    try {
      res = await consolePublishTenantCashVariancePolicy(tenantId, body, attempt.key);
    } catch {
      return NOT_SENT;
    }
    if (res.status === 429)
      return { kind: "rate-limited", requestId: requestIdStringOf(res.error) };
    const outcome = classifyPublishOutcome(res);
    if (outcome.kind === "regenerate-key") {
      held.delete(slot);
      return "again";
    }
    // The classic rule decides what keeps the key (425, 5xx); only the 429 above differs.
    if (outcome.kind === "saved" || !keepsKey(res, outcome)) held.delete(slot);
    if (outcome.kind === "saved" && res.data !== undefined) saved(res.data);
    if (res.status >= 500 && outcome.kind === "failed") {
      return { kind: "unknown", requestId: outcome.requestId };
    }
    return outcome;
  }

  async function submit(body: PublishTenantBody): Promise<PublishAnswer | undefined> {
    if (sending.current) return undefined;
    sending.current = true;
    setPending(true);
    try {
      // One silent retry, with a new key, when the server says the key itself was malformed.
      const first = await once(body);
      const answer = first === "again" ? await once(body) : first;
      if (answer !== "again") return answer;
      heldFor(qc).delete(slot);
      return { kind: "failed", messageKey: "cashPolicy.error.generic" };
    } finally {
      sending.current = false;
      setPending(false);
    }
  }

  return { submit, pending };
}
