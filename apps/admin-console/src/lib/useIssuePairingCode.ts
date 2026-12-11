/**
 * RT-372 (moved to lib by RT-1798, N5a): issues one pairing code. The Idempotency-Key is
 * non-replayable, so a NEW key is made for every call (never reused, never kept), and a failed or
 * unanswered call is never retried automatically. The result carries the secret code: the mutation
 * is not kept in the cache (`gcTime: 0`) and the caller resets it as soon as it has moved the code
 * into its own state.
 */
import { type PairingCodeIssueRequest, consoleIssuePairingCode } from "@/lib/device-queries";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useMutation, useQueryClient } from "@tanstack/react-query";

export function useIssuePairingCode() {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: (body: PairingCodeIssueRequest) =>
      consoleIssuePairingCode(body, newIdempotencyKey()),
    onSuccess: (res) => {
      if (res.status === 201)
        void client.invalidateQueries({ queryKey: ["devices", "pairing-codes"] });
    },
  });
}
