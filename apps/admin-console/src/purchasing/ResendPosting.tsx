import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { useT } from "@/i18n";
import {
  resendCauseKey,
  resendOutcomeKey,
  useAnswerFocus,
  usePurchaseResend,
} from "@/lib/purchaseResend";
import type { PostingState } from "@/lib/purchasing-queries";
import { useEffect, useRef, useState } from "react";

/** RTV-79: a refused document's "send again", its confirmation and the server's answer. */
export function ResendPosting({
  tenantId,
  posting,
}: Readonly<{ tenantId: string | null; posting: PostingState }>): React.JSX.Element | null {
  const t = useT();
  const resend = usePurchaseResend(tenantId);
  const [confirming, setConfirming] = useState(false);
  const { resendRef } = posting;
  const busy = resend.pending !== undefined;
  const result = resend.outcome?.result;
  const holder = useAnswerFocus<HTMLDivElement>(result);
  const submit = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // The step's own button is replaced by the next one: focus follows it.
  useEffect(() => {
    if (confirming) submit.current?.focus();
    else if (asked.current) opener.current?.focus();
    asked.current = confirming;
  }, [confirming]);
  if (!resendRef && !result) return null;
  return (
    <div className="surface__confirm">
      {resendRef && !confirming ? (
        <GatedButton
          ref={opener}
          className="btn-secondary"
          busy={busy}
          onClick={() => {
            resend.reset();
            setConfirming(true);
          }}
        >
          {t("postingRepair.action.send")}
        </GatedButton>
      ) : null}
      {resendRef && confirming ? (
        <section aria-label={t("postingRepair.confirm.label")}>
          <p className="surface__confirm-msg">
            {t(resendCauseKey(posting.reason))} {t("purchasing.resend.confirm")}
          </p>
          <div className="surface__confirm-actions">
            <button
              ref={submit}
              type="button"
              className="btn-primary"
              onClick={() => {
                setConfirming(false);
                void resend.confirm(resendRef, resendRef);
              }}
            >
              {t("postingRepair.confirm.submit")}
            </button>
            <button type="button" className="btn-ghost" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </section>
      ) : null}
      {result ? (
        <div ref={holder} tabIndex={-1}>
          <Banner
            variant={result.variant}
            message={t(resendOutcomeKey(result), { ref: result.documentRef ?? "" })}
            requestId={result.requestId}
            action={
              resend.canRetry ? (
                <GatedButton
                  className="btn-secondary"
                  busy={busy}
                  onClick={() => void resend.retry()}
                >
                  {t("postingRepair.retry")}
                </GatedButton>
              ) : undefined
            }
          />
        </div>
      ) : null}
    </div>
  );
}
