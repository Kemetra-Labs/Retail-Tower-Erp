import { useT } from "@/i18n";
import type {
  RedistributionAcceptResult,
  RedistributionProposal,
  RedistributionProposalLine,
} from "@/lib/redistribution-queries";
import type { RedistributionOutcome } from "@/lib/redistributionOutcomes";
import type { RedistributionWrites } from "@/lib/useRedistribution";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { type DraftRef, useDraftForm } from "../panel/draft";
import { FormSheet, useFocusFirstInvalid } from "../panel/formParts";
import { ConfirmDialog, Field } from "../ui";
import { ProposalOutcome } from "./RedistributionParts";
import { Mono } from "./countParts";
import { useCountsCopy } from "./countsCopy";
import { transfersPath } from "./transfersLogic";

/**
 * RT-1758 (W5) the two decisions that cross a consequence boundary, each confirmed first:
 *  - accept (live phase): the selected lines become shipment transfers in draft. Backend-Core checks
 *    every line again and may reduce or drop it; nothing is approved, shipped or reserved here.
 *  - reject: the proposal ends with a reason (1 to 500 characters), and that cannot be undone.
 * The page holds the writes, so a resend after an unclear answer reuses the held Idempotency-Key.
 */

const REASON_MAX = 500;

export interface LineNames {
  store: (storeId: string) => string;
  product: (productId: string) => string;
}

function ChosenLines({
  lines,
  names,
}: Readonly<{ lines: readonly RedistributionProposalLine[]; names: LineNames }>) {
  const t = useT();
  return (
    <ul className="d-transfer-confirm" data-testid="redistribution-confirm-lines">
      {lines.map((l) => (
        <li key={l.id}>
          {t("redistribution.confirm.line", {
            product: names.product(l.productId),
            quantity: l.quantity,
            unit: l.stockingUnit,
            source: names.store(l.sourceStoreId),
            destination: names.store(l.destinationStoreId),
          })}
        </li>
      ))}
    </ul>
  );
}

export function AcceptConfirm({
  proposal,
  lineIds,
  names,
  busy,
  onConfirm,
  onCancel,
}: Readonly<{
  proposal: RedistributionProposal;
  lineIds: readonly string[];
  names: LineNames;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>): React.JSX.Element {
  const t = useT();
  const chosen = proposal.lines.filter((l) => lineIds.includes(l.id));
  return (
    <ConfirmDialog
      title={t("redistribution.accept.title")}
      body={
        <>
          <p>{t("redistribution.accept.consequence", { count: chosen.length })}</p>
          <ChosenLines lines={chosen} names={names} />
          <p>{t("redistribution.accept.recheck")}</p>
          <p>{t("redistribution.confirm.undo")}</p>
        </>
      }
      confirmLabel={t("redistribution.accept.commit", { count: chosen.length })}
      cancelLabel={t("redistribution.dialog.cancel")}
      busy={busy}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/** What an accept did: per-outcome counts and each created draft transfer, opened in VNext. */
export function AcceptResult({
  result,
}: Readonly<{ result: RedistributionAcceptResult }>): React.JSX.Element {
  const t = useT();
  const counts = { created: 0, reduced: 0, dropped: 0 };
  for (const line of result.lines) counts[line.outcome.outcome] += 1;
  return (
    <output className="d-linebanner" data-testid="redistribution-accept-result">
      <div className="sp">
        <p>{t("redistribution.accept.resultCounts", counts)}</p>
        {result.transferIds.length > 0 ? (
          <>
            <p>{t("redistribution.accept.resultTransfers")}</p>
            <ul className="d-transfer-confirm">
              {result.transferIds.map((id) => (
                <li key={id}>
                  <TransferLink id={id} />
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </output>
  );
}

/** A created draft transfer, linked to its VNext record page (approve and dispatch live there). */
export function TransferLink({ id }: Readonly<{ id: string }>): React.JSX.Element {
  const t = useT();
  return (
    <Link to={transfersPath(id)} aria-label={t("redistribution.transfer.open", { id })}>
      <Mono value={id} />
    </Link>
  );
}

/**
 * Reject, in a Sheet at `?panel=redistribution-reject`: a required reason, then a confirm that says
 * it cannot be undone. Keyed on the reason (classic): the same reason after an unclear answer
 * replays the same key.
 */
export function RejectSheet({
  proposal,
  writes,
  draft,
  panel,
  onClose,
  onDone,
}: Readonly<{
  proposal: RedistributionProposal;
  writes: RedistributionWrites;
  draft: DraftRef;
  panel: string;
  onClose: () => void;
  onDone: () => void;
}>): React.JSX.Element {
  const t = useT();
  const c = useCountsCopy();
  const formId = useId();
  const form = useDraftForm<string>(draft, panel);
  const focusInvalid = useFocusFirstInvalid(formId);
  const [reason, setReason] = useState(() => form.restored ?? "");
  const [missing, setMissing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<RedistributionOutcome<unknown> | null>(null);
  const running = useRef(false);
  const trimmed = reason.trim();
  const dirty = trimmed !== "";
  form.sync(reason, dirty);

  function onSubmit(e: React.FormEvent<HTMLFormElement>): void {
    e.preventDefault();
    if (busy) return;
    if (!trimmed) {
      setMissing(true);
      focusInvalid();
      return;
    }
    setAsking(true);
  }

  async function send(): Promise<void> {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    await form.track(
      async () => {
        const answer = await writes.reject(proposal.id, trimmed);
        setAsking(false);
        setOutcome(answer);
        if (answer.kind !== "ok") return false;
        form.settle();
        onDone();
        return true;
      },
      () => setAsking(false),
    );
    running.current = false;
    setBusy(false);
  }

  return (
    <>
      <FormSheet
        c={c}
        form={form}
        dirty={dirty}
        busy={busy}
        onClose={onClose}
        title={t("redistribution.reject.title")}
        initialFocus="textarea"
        formId={formId}
        submitLabel={t("redistribution.reject.open")}
        submitDisabled={false}
        submitVariant="danger"
      >
        <p>{t("redistribution.reject.consequence")}</p>
        <form id={formId} onSubmit={onSubmit} noValidate className="d-prod-editfields">
          <Field
            label={t("redistribution.reject.reason")}
            hint={t("redistribution.reject.reasonHint", { max: REASON_MAX })}
            required
            error={missing ? t("redistribution.reject.missing") : undefined}
          >
            {(ids) => (
              <span className="d-input d-prod-textarea">
                <textarea
                  id={ids.id}
                  aria-describedby={ids.describedBy}
                  aria-invalid={ids.invalid || undefined}
                  aria-required="true"
                  rows={3}
                  maxLength={REASON_MAX}
                  dir="auto"
                  value={reason}
                  disabled={busy}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setOutcome(null);
                    if (missing) setMissing(false);
                  }}
                />
              </span>
            )}
          </Field>
          <ProposalOutcome outcome={outcome} />
        </form>
      </FormSheet>
      {asking ? (
        <ConfirmDialog
          title={t("redistribution.reject.title")}
          body={
            <>
              <p>{t("redistribution.reject.consequence")}</p>
              <p>{t("redistribution.reject.undo")}</p>
            </>
          }
          confirmLabel={t("redistribution.reject.commit")}
          cancelLabel={t("redistribution.dialog.cancel")}
          destructive
          busy={busy}
          onConfirm={() => void send()}
          onCancel={() => {
            if (!busy) setAsking(false);
          }}
        />
      ) : null}
    </>
  );
}
