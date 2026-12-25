import { useT } from "@/i18n";
import {
  resendCauseKey,
  resendOutcomeKey,
  useAnswerFocus,
  usePurchaseResend,
} from "@/lib/purchaseResend";
import type { PostingState } from "@/lib/purchasing-queries";
import { useRateLimit } from "@/lib/useRateLimit";
import { useState } from "react";
import { Button, ConfirmDialog, Note } from "../ui";

interface Refused {
  supplierName: string;
  businessDate: string;
  posting: PostingState;
}

/**
 * RTV-79: "send again" on a refused receipt or return, for the owner and the tenant admin: the
 * row's button, the confirmation and the server's answer (which stays after the row changes).
 */
export function useResend(tenantId: string, allowed: boolean) {
  const t = useT();
  const resend = usePurchaseResend(tenantId);
  const [asking, setAsking] = useState<{ ref: string; posting: PostingState } | null>(null);
  const waiting = useRateLimit().active;
  const busy = resend.pending !== undefined || waiting;
  const result = resend.outcome?.result;
  const holder = useAnswerFocus<HTMLOutputElement>(result);

  const button = (doc: Refused) => {
    const { resendRef } = doc.posting;
    if (!allowed || !resendRef) return null;
    return (
      <Button
        size="sm"
        variant="text"
        disabled={busy}
        aria-busy={resend.pending === resendRef || undefined}
        aria-label={t("purchasing.resend.sendOf", {
          supplier: doc.supplierName,
          date: doc.businessDate,
        })}
        onClick={() => {
          resend.reset();
          setAsking({ ref: resendRef, posting: doc.posting });
        }}
      >
        {t("postingRepair.action.send")}
      </Button>
    );
  };

  const ui = (
    <>
      {result ? (
        <output ref={holder} tabIndex={-1} className="d-stack d-stock-pad">
          <Note kind={result.variant === "success" || result.variant === "info" ? "info" : "warn"}>
            {t(resendOutcomeKey(result), { ref: result.documentRef ?? "" })}
            {result.requestId ? <bdi className="d-mono"> {result.requestId}</bdi> : null}
          </Note>
          {resend.canRetry ? (
            <Button size="sm" disabled={busy} onClick={() => void resend.retry()}>
              {t("postingRepair.retry")}
            </Button>
          ) : null}
        </output>
      ) : null}
      {asking ? (
        <ConfirmDialog
          title={t("postingRepair.confirm.label")}
          body={
            <p>
              {t(resendCauseKey(asking.posting.reason))} {t("purchasing.resend.confirm")}
            </p>
          }
          confirmLabel={t("postingRepair.confirm.submit")}
          cancelLabel={t("common.cancel")}
          onCancel={() => setAsking(null)}
          onConfirm={() => {
            const { ref } = asking;
            setAsking(null);
            void resend.confirm(ref, ref);
          }}
        />
      ) : null}
    </>
  );

  return { button, ui };
}
