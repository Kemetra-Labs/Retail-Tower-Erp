/**
 * RTV-79: send a refused receipt, invoice or return to ERPNext again, for the owner and the tenant
 * admin. The server says which documents may be sent (`posting.resendRef`); the write is the shared
 * posting repair. After any answer the purchasing lists are read again.
 */
import type { MessageKey } from "@/i18n";
import type { PostingRepairOutcome } from "@/lib/postingRepairOutcome";
import { type PostingSendState, usePostingSend } from "@/lib/usePostingSend";
import { purchasingKeys } from "@/lib/usePurchasing";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

export function usePurchaseResend(tenantId: string | null): PostingSendState<string> {
  const queryClient = useQueryClient();
  return usePostingSend<string>(() => {
    void queryClient.invalidateQueries({ queryKey: purchasingKeys.all(tenantId) });
  });
}

/**
 * The sent button goes away with its confirmation: when nothing holds focus as the answer arrives,
 * the answer takes it.
 */
export function useAnswerFocus<E extends HTMLElement>(answer: unknown): React.RefObject<E | null> {
  const holder = useRef<E>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (answer && (active === null || active === document.body)) holder.current?.focus();
  }, [answer]);
  return holder;
}

const CAUSE_KEY: Record<string, MessageKey> = {
  validation: "purchasing.resend.cause.validation",
  closed_period: "purchasing.resend.cause.closedPeriod",
  unmapped_item: "purchasing.resend.cause.unmappedItem",
  unmapped_account: "purchasing.resend.cause.unmappedAccount",
};

/** Why ERPNext refused it, from the Connector's typed reason (an unknown one reads as other). */
export const resendCauseKey = (reason: string | undefined): MessageKey =>
  CAUSE_KEY[reason ?? ""] ?? "purchasing.resend.cause.other";

/** The answer's message: the sale banner's, except where it speaks of a sale or its one cause. */
export function resendOutcomeKey(result: PostingRepairOutcome): MessageKey {
  if (result.kind === "still-failing") return "purchasing.resend.stillFailing";
  if (result.kind === "not-found") return "purchasing.resend.notFound";
  return result.messageKey;
}
