/**
 * RTV-79: send a refused receipt, invoice or return to ERPNext again, for the owner and the tenant
 * admin. The server says which documents may be sent (`posting.resendRef`); the write is the shared
 * posting repair. After any answer the purchasing lists are read again.
 */
import type { MessageKey, useT } from "@/i18n";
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
 * the answer takes it. `sendable` changes when the list is read again and the button is gone.
 */
export function useAnswerFocus<E extends HTMLElement>(
  answer: unknown,
  sendable?: unknown,
): React.RefObject<E | null> {
  const holder = useRef<E>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sendable` only re-checks the focus.
  useEffect(() => {
    const active = document.activeElement;
    if (answer && (active === null || active === document.body)) holder.current?.focus();
  }, [answer, sendable]);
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

/** The answers whose sale wording does not fit a purchase document. */
const OUTCOME_KEY: Partial<Record<PostingRepairOutcome["kind"], MessageKey>> = {
  "still-failing": "purchasing.resend.stillFailing",
  "not-found": "purchasing.resend.notFound",
  "already-posted": "purchasing.resend.alreadyPosted",
  "already-sent": "purchasing.resend.alreadySent",
};

/** The document's name in the reference the server stored (`{"doctype","name"}`, or a bare name). */
function documentName(ref: string): string {
  try {
    const parsed: unknown = JSON.parse(ref);
    if (parsed && typeof parsed === "object" && "name" in parsed) return String(parsed.name);
  } catch {
    // A bare name.
  }
  return ref;
}

export function resendOutcomeText(
  t: ReturnType<typeof useT>,
  result: PostingRepairOutcome,
): string {
  return t(OUTCOME_KEY[result.kind] ?? result.messageKey, {
    ref: documentName(result.documentRef ?? ""),
  });
}
