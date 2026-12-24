/**
 * RT-1515 (PR 2) shared pieces of the shipment-Transfer write forms: the
 * outcome of a write that was not recorded (copy by `error.code`, with the
 * request id; never the server's own message text) and the submit row.
 *
 * No answer, or a server failure, says it is unknown whether the request was
 * recorded, and the submit button becomes a retry of the SAME request: it reuses
 * the held Idempotency-Key, so it cannot record twice. Once the details differ
 * from such a try, the form says it may be recorded and where to check (RTV-137).
 */
import { Banner } from "@/components/Banner";
import { GatedButton } from "@/components/GatedButton";
import { UnknownResult } from "@/components/UnknownResult";
import { type MessageKey, useT } from "@/i18n";
import type { Unconfirmed } from "@/lib/write-outcome";
import { type WriteOutcome, refusalText } from "@/stock-core/transferWriteLogic";
import { Machine } from "../parts";

export function WriteNotice({
  outcome,
  unconfirmed,
  earlierKey = "transfers.write.earlier.action",
}: Readonly<{
  outcome: WriteOutcome | null;
  unconfirmed: Unconfirmed | null;
  earlierKey?: MessageKey;
}>): React.JSX.Element | null {
  const t = useT();
  if (outcome?.kind === "recorded") return null;
  return (
    <>
      {outcome?.kind === "rejected" ? <Refused outcome={outcome} /> : null}
      <UnknownResult
        outcome={outcome}
        unconfirmed={unconfirmed}
        failed={t("transfers.write.failed")}
        earlier={t(earlierKey)}
      />
    </>
  );
}

function Refused({
  outcome,
}: Readonly<{ outcome: Extract<WriteOutcome, { kind: "rejected" }> }>): React.JSX.Element {
  const t = useT();
  const refusal = refusalText(outcome, t);
  return (
    <div data-testid="transfer-write-refusal">
      <Banner variant="danger" message={refusal.message} requestId={outcome.requestId} />
      {refusal.unknownCode ? (
        <p className="inventory__note">
          {t.rich("transfers.write.error.code", { code: <Machine value={refusal.unknownCode} /> })}
        </p>
      ) : null}
    </div>
  );
}

/** Submit, and a quiet Close: the label reads Retry after a no-answer outcome. */
export function SubmitRow({
  label,
  className = "btn-primary",
  pending,
  outcome,
  onClose,
  onSubmit,
  sameRequest,
}: Readonly<{
  label: string;
  className?: string;
  pending: boolean;
  outcome: WriteOutcome | null;
  onClose: () => void;
  /** For a form that cannot be a `<form>` (it holds a search form): a click submits. */
  onSubmit?: () => void;
  /** The input on screen is the unanswered request: only then is the button a resend of it. */
  sameRequest: boolean;
}>): React.JSX.Element {
  const t = useT();
  // After an edit the button sends a new request, so it must not read as a resend.
  const retry = outcome?.kind === "failed" && sameRequest;
  return (
    <div className="transfers__actions">
      <GatedButton
        type={onSubmit ? "button" : "submit"}
        className={className}
        disabled={pending}
        onClick={onSubmit}
      >
        {pending ? t("common.loading") : retry ? t("transfers.write.retry") : label}
      </GatedButton>
      <button type="button" className="btn-ghost" onClick={onClose} disabled={pending}>
        {t("common.close")}
      </button>
    </div>
  );
}
