/**
 * RT-1694 hooks: one TanStack Query read of the tenant's VAT registration
 * switch, and the owner's publish.
 *
 * The read travels as a result (`VatSettingRead`), never a thrown error. After
 * a saved publish the answer replaces the cached read; after any other answer
 * the read is fetched again so the screen shows the server's current value.
 * The `Idempotency-Key` is tied to the body (`reuseOrNewKey`): a retry of the
 * same change after no answer, a 425 or a 429 reuses it, so the server replays
 * instead of writing a second revision.
 */
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import {
  type PublishTenantVatSettingBody,
  consoleGetTenantVatSetting,
  consolePublishTenantVatSetting,
} from "@/lib/vat-setting-queries";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import {
  type PublishOutcome,
  type VatSettingRead,
  classifyPublish,
  classifyRead,
  keepsKey,
} from "./vatSettingLogic";

const vatSettingKeys = {
  setting: (tenantId: string) => ["vat-setting", tenantId] as const,
};

function countsLines(read: VatSettingRead | undefined): boolean {
  return read?.kind === "ok" && read.setting.lineTreatment !== undefined;
}

/** `alwaysRead`: read again each time this caller opens, whatever is cached. */
export function useVatSettingQuery(tenantId: string, enabled = true, alwaysRead = false) {
  return useQuery({
    queryKey: vatSettingKeys.setting(tenantId),
    enabled,
    queryFn: async (): Promise<VatSettingRead> => {
      try {
        return classifyRead(await consoleGetTenantVatSetting(tenantId));
      } catch {
        return { kind: "error", status: 0 };
      }
    },
    retry: false,
    // RTV-135: with VAT per product on, the read counts open products and sales: always read again,
    // also on return from the tab where they were corrected. A failed read is never kept.
    staleTime: (q) =>
      !alwaysRead && q.state.data?.kind === "ok" && !countsLines(q.state.data) ? 60_000 : 0,
    refetchOnWindowFocus: (q) => countsLines(q.state.data),
  });
}

export interface VatSettingPublish {
  submit: (body: PublishTenantVatSettingBody) => Promise<PublishOutcome>;
  pending: boolean;
}

export function useVatSettingPublish(tenantId: string): VatSettingPublish {
  const queryClient = useQueryClient();
  const key = vatSettingKeys.setting(tenantId);
  const attempt = useRef<KeyedAttempt | null>(null);
  const mutation = useMutation({
    mutationFn: async (body: PublishTenantVatSettingBody): Promise<PublishOutcome> => {
      const current = reuseOrNewKey(attempt.current, JSON.stringify(body));
      attempt.current = current;
      let outcome: PublishOutcome;
      try {
        outcome = classifyPublish(
          await consolePublishTenantVatSetting(tenantId, body, current.key),
        );
      } catch {
        outcome = { kind: "failed" };
      }
      if (!keepsKey(outcome)) attempt.current = null;
      return outcome;
    },
    onSuccess: (outcome) => {
      if (outcome.kind !== "saved") {
        void queryClient.invalidateQueries({ queryKey: key });
        return;
      }
      const read: VatSettingRead = { kind: "ok", setting: outcome.setting };
      queryClient.setQueryData(key, read);
    },
  });
  return { submit: mutation.mutateAsync, pending: mutation.isPending };
}
