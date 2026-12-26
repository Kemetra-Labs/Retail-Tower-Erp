/**
 * RTV-166: the store page's receipt details, the name, address and tax registration id its tills print. owner /
 * tenant_admin edit; store_manager reads; anyone else gets nothing and nothing is requested (the server stays the
 * authority). A till picks a change up when it is next online, for new sales only.
 */
import { InlineError } from "@/components/InlineError";
import { useActiveContextValue } from "@/context/ActiveContextProvider";
import { roleCodeOf } from "@/context/effectiveRole";
import { type MessageKey, useT } from "@/i18n";
import { canConfigurePolicy, canReadStorePolicy } from "@/lib/cashPolicyAccess";
import { type KeyedAttempt, reuseOrNewKey } from "@/lib/idempotency-key";
import {
  type ReceiptDetailsRead,
  type StoreReceiptDetails,
  consoleSetStoreReceiptDetails,
  receiptDetailsKey,
  useStoreReceiptDetails,
} from "@/lib/store-receipt-details-queries";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

const FIELDS = [
  { name: "branchName", label: "stores.receipt.name", max: 256 },
  { name: "branchAddress", label: "stores.receipt.address", max: 512 },
  { name: "taxRegistrationId", label: "stores.receipt.taxId", max: 64 },
] as const;

type Draft = Record<(typeof FIELDS)[number]["name"], string>;
type Notice = { key: MessageKey; danger: boolean; requestId?: string };

function ReceiptForm({
  storeId,
  current,
  onSaved,
}: Readonly<{
  storeId: string;
  current: StoreReceiptDetails["current"];
  onSaved: (n: Notice) => void;
}>) {
  const t = useT();
  const qc = useQueryClient();
  const attempt = useRef<KeyedAttempt | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [missing, setMissing] = useState(false);
  const [draft, setDraft] = useState<Draft>({
    branchName: current?.branchName ?? "",
    branchAddress: current?.branchAddress ?? "",
    taxRegistrationId: current?.taxRegistrationId ?? "",
  });

  /** A verdict on the body: what to say, with the cache brought up to date. */
  async function settle(
    res: Awaited<ReturnType<typeof consoleSetStoreReceiptDetails>>,
  ): Promise<Notice> {
    if (res.status === 200 && res.data) {
      attempt.current = undefined;
      // A read still in flight is older than this answer; read again, as a replayed save can be older too.
      await qc.cancelQueries({ queryKey: receiptDetailsKey(storeId) });
      qc.setQueryData(receiptDetailsKey(storeId), { kind: "ok", data: res.data });
      void qc.invalidateQueries({ queryKey: receiptDetailsKey(storeId) });
      return { key: "stores.receipt.saved", danger: false };
    }
    if (res.status === 409) {
      attempt.current = undefined;
      await qc.invalidateQueries({ queryKey: receiptDetailsKey(storeId) });
      return { key: "stores.receipt.changed", danger: true, requestId: res.requestId };
    }
    return { key: "stores.receipt.saveFailed", danger: true, requestId: res.requestId };
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    if (pending) return;
    const blank = FIELDS.some((f) => draft[f.name].trim() === "");
    setMissing(blank);
    if (blank) return;
    const body = {
      expectedRevisionId: current?.revisionId ?? null,
      branchName: draft.branchName.trim(),
      branchAddress: draft.branchAddress.trim(),
      taxRegistrationId: draft.taxRegistrationId.trim(),
    };
    attempt.current = reuseOrNewKey(attempt.current, JSON.stringify(body));
    setPending(true);
    try {
      const res = await consoleSetStoreReceiptDetails(storeId, body, attempt.current.key);
      onSaved(await settle(res));
    } catch {
      // Nothing reached a verdict: a retry of this body reuses its key.
      onSaved({ key: "stores.receipt.saveFailed", danger: true });
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="surface__form" onSubmit={(e) => void submit(e)} noValidate>
      {FIELDS.map((f) => (
        <div className="field" key={f.name}>
          <label htmlFor={`store-receipt-${f.name}`}>{t(f.label)}</label>
          <input
            id={`store-receipt-${f.name}`}
            className="input"
            autoComplete="off"
            dir={f.name === "taxRegistrationId" ? "ltr" : "auto"}
            maxLength={f.max}
            value={draft[f.name]}
            disabled={pending}
            onChange={(e) => setDraft((d) => ({ ...d, [f.name]: e.target.value }))}
          />
        </div>
      ))}
      <InlineError message={missing ? t("stores.receipt.allRequired") : undefined} />
      <div className="surface__actions">
        <button type="submit" className="btn-secondary" disabled={pending}>
          {t("stores.receipt.save")}
        </button>
      </div>
    </form>
  );
}

function LoadFailed({
  result,
  onRetry,
}: Readonly<{ result: Extract<ReceiptDetailsRead, { kind: "error" }>; onRetry: () => void }>) {
  const t = useT();
  return (
    <div role="alert">
      <p className="field__hint">
        {t("stores.receipt.loadFailed")}{" "}
        {result.requestId ? <bdi dir="ltr">{result.requestId}</bdi> : null}
      </p>
      <button type="button" className="btn-secondary" onClick={onRetry}>
        {t("stores.receipt.retry")}
      </button>
    </div>
  );
}

/** The form for an editor; the saved values alone for a reader. */
function Saved({
  storeId,
  current,
  editable,
  onSaved,
}: Readonly<{
  storeId: string;
  current: StoreReceiptDetails["current"];
  editable: boolean;
  onSaved: (n: Notice) => void;
}>) {
  const t = useT();
  return (
    <>
      {current === null ? <p className="field__hint">{t("stores.receipt.none")}</p> : null}
      {editable ? (
        <ReceiptForm
          key={current?.revisionId ?? "none"}
          storeId={storeId}
          current={current}
          onSaved={onSaved}
        />
      ) : null}
      {!editable && current ? (
        <dl className="surface__detail">
          {FIELDS.map((f) => (
            <div key={f.name}>
              <dt>{t(f.label)}</dt>
              <dd>
                <bdi dir="auto">{current[f.name]}</bdi>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function ReceiptBody({ storeId, editable }: Readonly<{ storeId: string; editable: boolean }>) {
  const t = useT();
  const read = useStoreReceiptDetails(storeId);
  const [notice, setNotice] = useState<Notice | undefined>();
  const result = read.data;

  return (
    <section className="cash-policy" aria-labelledby="store-receipt-title">
      <header>
        <h2 id="store-receipt-title" className="surface__section-title">
          {t("stores.receipt.title")}
        </h2>
        <p className="content__sub">{t("stores.receipt.sub")}</p>
      </header>
      {notice ? (
        <p role={notice.danger ? "alert" : "status"} className="field__hint">
          {t(notice.key)} {notice.requestId ? <bdi dir="ltr">{notice.requestId}</bdi> : null}
        </p>
      ) : null}
      {result?.kind === "error" ? (
        <LoadFailed result={result} onRetry={() => void read.refetch()} />
      ) : null}
      {result?.kind === "ok" ? (
        <Saved
          storeId={storeId}
          current={result.data.current}
          editable={editable}
          onSaved={setNotice}
        />
      ) : null}
    </section>
  );
}

export function StoreReceiptSection({
  storeId,
}: Readonly<{ storeId: string }>): React.JSX.Element | null {
  const { context } = useActiveContextValue();
  const role = roleCodeOf(context);
  if (!canReadStorePolicy(role)) return null;
  return <ReceiptBody key={storeId} storeId={storeId} editable={canConfigurePolicy(role)} />;
}
