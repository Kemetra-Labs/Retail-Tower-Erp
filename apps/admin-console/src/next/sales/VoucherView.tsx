import { type Locale, type MessageKey, useT } from "@/i18n";
import { consoleCancelVoucher } from "@/lib/client";
import { newIdempotencyKey } from "@/lib/idempotency-key";
import { useRateLimit } from "@/lib/useRateLimit";
import { type VoucherReadError, useVoucher, voucherQueryKeys } from "@/lib/useVouchers";
import { type VoucherRow, canCancelVoucher, formatVoucherAmount } from "@/lib/voucherLogic";
import { classifyCancelOutcome } from "@/lib/voucherOutcomes";
import type { SaleScope } from "@/sales-core/useSales";
import { isUuid } from "@/stock-core/inventoryReadLogic";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useShell } from "../frame/context";
import { SavedToast, useToast } from "../panel/Toast";
import { useFocusAfterMove } from "../panel/useFocusAfterMove";
import { dateTimeYearLabel } from "../today/format";
import { Panel } from "../today/parts";
import type { ScopeStoreRow } from "../types";
import { Button, ConfirmDialog } from "../ui";
import { LoadingPanel } from "../workspace";
import { ValidIn, VoucherStatusPill } from "./Vouchers";
import { vouchersPath } from "./vouchersLogic";
import { BackLink, Facts, Mono, NoticeLine, ViewHead } from "./writeParts";
import "./writes.css";

/**
 * RT-1761 (W7) one voucher in VNext (`/next/sales/vouchers/:voucherId`), read from the server
 * (`consoleGetVoucher`): value, status, where it is valid, expiry, batch and any redemption. The
 * code is never here (`Voucher` has no code). Cancel (decision 5A, while it is stored active, also
 * once its expiry has passed) asks first, naming the voucher, where it is valid and that it cannot
 * be undone. Cancel is replayable: its Idempotency-Key belongs to this voucher's cancel, not to the
 * click, so a retry after no answer, a 425, a 429 or a 5xx resends the same key; a terminal answer
 * drops it. A redeemed voucher (409) shows the classic words and the re-read state.
 */

const READ_KEYS: Record<VoucherReadError["kind"], MessageKey> = {
  session: "vouchers.errors.session",
  forbidden: "vouchers.errors.forbidden",
  notFound: "vouchers.detail.notFound",
  generic: "vouchers.detail.loadFailed",
};

const STATUS_H = "d-voucher-status-h";
const CANCEL = "d-voucher-cancel";

interface Notice {
  messageKey: MessageKey;
  requestId?: string;
}

function VoucherFacts({
  v,
  stores,
  locale,
}: Readonly<{ v: VoucherRow; stores: readonly ScopeStoreRow[]; locale: Locale }>) {
  const t = useT();
  const money = (minor: number) => <Mono value={formatVoucherAmount(minor, v.currency_code)} />;
  const when = (at: string) => <span className="d-tnum">{dateTimeYearLabel(at, locale)}</span>;
  const r = v.redemption;
  return (
    <Facts
      rows={[
        [t("vouchers.detail.value"), money(v.amount_minor)],
        [t("vouchers.detail.validIn"), <ValidIn key="in" row={v} stores={stores} />],
        [
          t("vouchers.detail.expires"),
          v.expires_at ? when(v.expires_at) : t("vouchers.list.noExpiry"),
        ],
        [t("vouchers.detail.issued"), when(v.created_at)],
        v.cancelled_at ? [t("vouchers.detail.cancelledAt"), when(v.cancelled_at)] : null,
        r ? [t("vouchers.detail.redeemedAt"), when(r.redeemed_at)] : null,
        r ? [t("vouchers.detail.applied"), money(r.applied_amount_minor)] : null,
        r ? [t("vouchers.detail.forfeited"), money(r.forfeited_amount_minor)] : null,
        [
          t("vouchers.detail.note"),
          v.note ? (
            <bdi key="n" dir="auto">
              {v.note}
            </bdi>
          ) : (
            t("vouchers.detail.noNote")
          ),
        ],
        [t("vouchers.detail.batch"), <Mono key="b" value={v.batch_id} />],
        [t("vouchers.detail.voucherId"), <Mono key="i" value={v.voucher_id} />],
      ]}
    />
  );
}

/** The keyed cancel: one request at a time, the key kept until a terminal answer. */
function useCancel(scope: SaleScope, voucherId: string, done: (k: MessageKey) => void) {
  const qc = useQueryClient();
  const key = useRef<string | undefined>(undefined);
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<Notice | undefined>();
  const reread = () => qc.invalidateQueries({ queryKey: voucherQueryKeys.all(scope.tenantId) });
  const cancel = async (): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    key.current ??= newIdempotencyKey();
    setPending(true);
    setNotice(undefined);
    try {
      const outcome = classifyCancelOutcome(await consoleCancelVoucher(voucherId, key.current));
      if (outcome.kind === "cancelled") {
        key.current = undefined;
        done(
          outcome.alreadyCancelled
            ? "vouchers.detail.alreadyCancelled"
            : "vouchers.detail.cancelled",
        );
        await reread();
        return;
      }
      if (!outcome.keepKey) key.current = undefined;
      setNotice({ messageKey: outcome.messageKey, requestId: outcome.requestId });
      // Redeemed or gone meanwhile: show what the voucher is now.
      if (!outcome.keepKey) await reread();
    } catch {
      // No answer: the cancel may have landed; the same key replays it.
      setNotice({ messageKey: "vouchers.detail.cancelFailed" });
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  return { cancel, pending, notice };
}

function Body({
  scope,
  voucherId,
  locale,
}: Readonly<{ scope: SaleScope; voucherId: string; locale: Locale }>) {
  const t = useT();
  const { adapter } = useShell();
  const stores = adapter.useStores();
  const qc = useQueryClient();
  const { voucher, isLoading, error } = useVoucher(scope.tenantId, voucherId);
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const waiting = useRateLimit().active;
  const write = useCancel(scope, voucherId, (k) => {
    setAsking(false);
    toast.note(t(k));
  });
  // After the confirm closes on an answer, focus goes to the status heading (the button is gone).
  useFocusAfterMove(`${voucher?.status ?? ""}`, CANCEL, STATUS_H);
  if (isLoading) return <LoadingPanel label={t("vouchers.detail.loading")} height={200} />;
  if (error || !voucher) {
    const kind = error?.kind ?? "generic";
    return (
      <section className="d-panel d-sw-pad">
        {/* What the cancel answered (e.g. already redeemed) stays, even when the re-read fails. */}
        {write.notice ? (
          <NoticeLine messageKey={write.notice.messageKey} requestId={write.notice.requestId} />
        ) : null}
        <NoticeLine
          messageKey={READ_KEYS[kind]}
          requestId={error?.requestId}
          retry={
            kind === "generic"
              ? () =>
                  void qc.invalidateQueries({
                    queryKey: voucherQueryKeys.detail(scope.tenantId, voucherId),
                  })
              : undefined
          }
          retryLabel={t("catalog.picker.retry")}
        />
      </section>
    );
  }
  const amount = formatVoucherAmount(voucher.amount_minor, voucher.currency_code);
  const cancellable = canCancelVoucher(voucher.status);
  return (
    <>
      <Panel
        id={STATUS_H}
        title={t("vouchers.detail.title")}
        aside={<VoucherStatusPill status={voucher.status} />}
      >
        <div className="d-sw-body">
          {write.notice ? (
            <NoticeLine messageKey={write.notice.messageKey} requestId={write.notice.requestId} />
          ) : null}
          <VoucherFacts v={voucher} stores={stores.rows} locale={locale} />
          <p className="d-muted">{t("vouchers.detail.codeNote")}</p>
          {cancellable ? (
            <div className="d-sw-actions">
              <Button
                id={CANCEL}
                variant="danger"
                disabled={write.pending || waiting}
                onClick={() => setAsking(true)}
              >
                {t("vouchers.detail.cancel")}
              </Button>
            </div>
          ) : null}
        </div>
      </Panel>
      {asking && cancellable ? (
        <ConfirmDialog
          title={t("vouchers.next.cancelTitle")}
          body={
            <>
              <Facts
                rows={[
                  [t("vouchers.detail.value"), <Mono key="a" value={amount} />],
                  [
                    t("vouchers.detail.validIn"),
                    <ValidIn key="in" row={voucher} stores={stores.rows} />,
                  ],
                ]}
              />
              <p>{t("vouchers.detail.cancelPrompt")}</p>
            </>
          }
          confirmLabel={t("vouchers.detail.cancelConfirm")}
          cancelLabel={t("vouchers.detail.cancelKeep")}
          destructive
          busy={write.pending}
          confirmDisabled={waiting}
          onConfirm={() =>
            void write.cancel().then(() => {
              setAsking(false);
            })
          }
          onCancel={() => {
            if (!write.pending) setAsking(false);
          }}
        />
      ) : null}
      <SavedToast note={toast.toast} onDone={toast.clear} />
    </>
  );
}

export function VoucherView({
  scope,
  voucherId,
  locale,
}: Readonly<{ scope: SaleScope; voucherId: string; locale: Locale }>): React.JSX.Element {
  const t = useT();
  return (
    <>
      <BackLink to={vouchersPath()} label={t("vouchers.next.back")} />
      <ViewHead title={t("vouchers.list.title")} />
      {isUuid(voucherId) ? (
        // A new voucher is a new cancel: its key, notice and confirm never carry over.
        <Body key={voucherId} scope={scope} voucherId={voucherId} locale={locale} />
      ) : (
        <section className="d-panel">
          <div className="d-empty">
            <h3>{t("vouchers.detail.notFound")}</h3>
          </div>
        </section>
      )}
    </>
  );
}
