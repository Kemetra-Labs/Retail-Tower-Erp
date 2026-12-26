import { useT } from "@/i18n";
import { useLocale } from "@/i18n";
import { canManageMappings } from "@/lib/erpMappingLogic";
import { zonePlace } from "@/lib/timezones";
import {
  type FixFirst,
  type PostingSide,
  type SideView,
  failureViews,
} from "@/sales-core/postingFailureLogic";
import { shiftClosesHref, tenderMethodKey } from "@/sales-core/saleLogic";
import { usePostingRepair } from "@/sales-core/usePostingRepair";
import { type SaleScope, useSaleDetail } from "@/sales-core/useSales";
import { useVatPerProduct } from "@/sales-core/useVatPerProduct";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Ic } from "../icons";
import { allowedLink } from "../links";
import { fmtQty } from "../quantity";
import { isSheet, useSheetContainment } from "../today/RecordPanel";
import { dateTimeLabel, fmtAmount } from "../today/format";
import { Button, Check, ConfirmDialog, Note, Pill, trapTab } from "../ui";
import type { SalesCopy } from "./copy";
import { Amt, FailurePanel, Loading } from "./parts";

/**
 * RT-1729 the receipt record panel (RT-1723 section 4): one `consoleGetSale` read, on opening. For a
 * failed posting it says What, Safety, Action and Evidence; the one write, "Send to ERPNext again",
 * is the existing `repairPosting` through `usePostingRepair`, offered only when the server returns a
 * repair handle under full disclosure, and only after a confirmation. Failure detail is for
 * system-detail roles only (D10); everyone else sees the receipt. An end-edge panel on a desktop, a
 * full-height sheet on a phone (CSS). Esc closes it and returns focus to the row.
 */
interface Props {
  c: SalesCopy;
  scope: SaleScope;
  sys: boolean;
  saleRef: string;
  /** The store the list on screen reads; a record of another store is not shown. */
  storeId: string;
  allowed: ReadonlySet<string>;
  onClose: () => void;
}

function tenderLabel(c: SalesCopy, method: string): string {
  switch (tenderMethodKey({ method })) {
    case "sales.tender.cash":
      return c.tenderCash;
    case "sales.tender.card_external":
      return c.tenderCard;
    case "sales.tender.voucher":
      return c.tenderVoucher;
    case "sales.tender.mobile_wallet":
      return c.tenderWallet;
    case "sales.tender.instapay":
      return c.tenderInstapay;
    default:
      return c.tenderUnknown;
  }
}

/** RT-1808: the cause to fix before sending again, and where it is fixed when that is here. */
function FixFirstNote({
  c,
  fix,
  linksHref,
}: Readonly<{ c: SalesCopy; fix: FixFirst; linksHref: string | null }>): React.JSX.Element {
  const links = fix === "mapping" ? linksHref : null;
  return (
    <div className="d-stack">
      <p>{c.fixFirst[fix]}</p>
      {links ? (
        <Link className="d-btn d-btn--primary" to={links}>
          {c.fixMappingLink}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ) : null}
    </div>
  );
}

/** RT-1808: after a deterministic cause, sending again is a secondary step, never the first. */
function SendAgain({
  c,
  fix,
  busy,
  onSend,
}: Readonly<{ c: SalesCopy; fix: FixFirst | null; busy: boolean; onSend: () => void }>) {
  const label = fix ? c.sendAgainAfterFix : c.sendAgain;
  return (
    <button
      type="button"
      className={fix ? "d-btn" : "d-btn d-btn--primary"}
      aria-busy={busy || undefined}
      aria-disabled={busy}
      onClick={() => !busy && onSend()}
    >
      <Ic name="retry" size="sm" />
      {busy ? c.sending : label}
    </button>
  );
}

function SideBlock({
  c,
  view,
  repair,
  timeZone,
  linksHref,
  tenantId,
}: Readonly<{
  c: SalesCopy;
  view: SideView;
  tenantId: string | null;
  repair: ReturnType<typeof usePostingRepair>;
  timeZone: string;
  /** Books › Links, when this person may open it; null hides the link (RT-1808). */
  linksHref: string | null;
}>): React.JSX.Element {
  const t = useT();
  const locale = useLocale();
  const [confirm, setConfirm] = useState(false);
  const [readVatAgain, setReadVatAgain] = useState(false);
  const vatHint = useId();
  // RTV-135: "read the VAT category again", asked for when a sale's confirmation opens.
  const vat = useVatPerProduct(tenantId, confirm && view.side === "sale");
  const side = view.side === "sale" ? c.sideSale : c.sideReversal;
  if (view.kind !== "detail") {
    return (
      <Note kind="crit">
        <b>{c.what}</b>
        {view.kind === "changed" ? c.changedState : c.stateOnly}
      </Note>
    );
  }
  const busy = repair.pending === view.side;
  return (
    <div className="d-sales-fail">
      <Note kind="crit">
        <b>{c.what}</b>
        {c.postingFailedWhat(side)} {t(view.causeKey)}
      </Note>
      <Note kind="info">
        <b>{c.safety}</b>
        {c.safetyBody}
      </Note>
      <div>
        <h3 className="d-h3">{c.action}</h3>
        {view.fixFirst ? <FixFirstNote c={c} fix={view.fixFirst} linksHref={linksHref} /> : null}
        {view.workItemRef ? (
          <SendAgain
            c={c}
            fix={view.fixFirst}
            busy={busy}
            onSend={() => {
              setReadVatAgain(false);
              setConfirm(true);
            }}
          />
        ) : (
          <p className="d-muted">{c.categoryOnly}</p>
        )}
      </div>
      <div>
        <h3 className="d-h3">{c.evidence}</h3>
        <dl className="d-kv">
          <dt>{c.failedAt}</dt>
          <dd className="d-tnum">{dateTimeLabel(view.deadLetteredAt, locale)}</dd>
        </dl>
        <span className="d-sr">{c.storeTimeIn(zonePlace(timeZone, locale))}</span>
        <TechDetail c={c} view={view} />
      </div>
      {confirm && view.workItemRef ? (
        <ConfirmDialog
          title={c.confirmTitle}
          body={
            <>
              <p>{c.confirmBody}</p>
              {vat.state === "on" ? (
                <>
                  <Check
                    label={t("postingRepair.vatAgain.label")}
                    aria-describedby={vatHint}
                    checked={readVatAgain}
                    onChange={(e) => setReadVatAgain(e.target.checked)}
                  />
                  <p id={vatHint} className="d-muted">
                    {t("postingRepair.vatAgain.hint")}
                  </p>
                </>
              ) : null}
              {vat.state === "unread" ? (
                <Note kind="info">
                  {t("postingRepair.vatAgain.unread")}{" "}
                  <Button onClick={vat.retry}>{t("postingRepair.vatAgain.check")}</Button>
                </Note>
              ) : null}
            </>
          }
          confirmDisabled={vat.state === "checking"}
          confirmLabel={c.confirmYes}
          cancelLabel={c.confirmNo}
          onCancel={() => setConfirm(false)}
          onConfirm={() => {
            const ref = view.workItemRef as string;
            setConfirm(false);
            void repair.confirm(view.side as PostingSide, ref, vat.state === "on" && readVatAgain);
          }}
        />
      ) : null}
    </div>
  );
}

/** RT-1812: the ERP document and its raw reply stay available, folded, never as merchant copy. */
function TechDetail({
  c,
  view,
}: Readonly<{ c: SalesCopy; view: Extract<SideView, { kind: "detail" }> }>) {
  if (!view.document && !view.reason) return null;
  return (
    <details className="d-tech">
      <summary>{c.techDetail}</summary>
      <dl className="d-kv">
        {view.document ? (
          <>
            <dt>{c.document}</dt>
            <dd className="d-mono">
              <bdi>{`${view.document.doctype} ${view.document.name}`}</bdi>
            </dd>
          </>
        ) : null}
        {view.reason ? (
          <>
            <dt>{c.reason}</dt>
            <dd className="d-mono">
              <bdi>{view.reason}</bdi>
            </dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}

function Outcome({
  c,
  repair,
}: Readonly<{
  c: SalesCopy;
  repair: ReturnType<typeof usePostingRepair>;
}>): React.JSX.Element | null {
  const t = useT();
  const { outcome } = repair;
  if (!outcome) return null;
  const { result } = outcome;
  const kind = result.variant === "success" ? "info" : result.variant === "info" ? "info" : "crit";
  return (
    <output className="d-stack">
      <Note kind={kind}>
        {result.documentRef
          ? t(result.messageKey, { ref: result.documentRef })
          : t(result.messageKey)}
        {result.requestId ? (
          <>
            {" "}
            {c.requestId}: <bdi className="d-mono">{result.requestId}</bdi>
          </>
        ) : null}
      </Note>
      {repair.canRetry ? (
        <button type="button" className="d-btn d-btn--sm" onClick={() => void repair.retry()}>
          {c.retrySend}
        </button>
      ) : null}
    </output>
  );
}

/** A UUID is case-insensitive. */
const sameStore = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

type Detail = NonNullable<ReturnType<typeof useSaleDetail>["detail"]>;
type Repair = ReturnType<typeof usePostingRepair>;

function Tenders({ c, detail }: Readonly<{ c: SalesCopy; detail: Detail }>) {
  const currency = detail.summary.currencyCode;
  if (detail.tenderState !== "recorded" || detail.tenders.length === 0) {
    return <>{c.tendersNotRecorded}</>;
  }
  return detail.tenders.map((x) => (
    <div key={`${x.sequence}-${x.method}-${x.amount}`}>
      {tenderLabel(c, x.method)} · <Amt value={x.amount} code={currency} />
    </div>
  ));
}

function Facts({ c, detail }: Readonly<{ c: SalesCopy; detail: Detail }>) {
  const locale = useLocale();
  const item = detail.summary;
  return (
    <dl className="d-kv">
      <dt>{c.occurred}</dt>
      <dd className="d-tnum">{dateTimeLabel(item.occurredAt, locale)}</dd>
      <dt>{c.till}</dt>
      <dd>{item.device.label ?? "—"}</dd>
      <dt>{c.cashier}</dt>
      <dd>{item.operator.displayName ?? c.noName}</dd>
      <dt>{c.tenders}</dt>
      <dd>
        <Tenders c={c} detail={detail} />
      </dd>
      {detail.changeGiven ? (
        <>
          <dt>{c.change}</dt>
          <dd>
            <Amt value={detail.changeGiven} code={item.currencyCode} />
          </dd>
        </>
      ) : null}
    </dl>
  );
}

function Lines({ c, detail }: Readonly<{ c: SalesCopy; detail: Detail }>) {
  const item = detail.summary;
  return (
    <div>
      <h3 className="d-h3">{c.lines}</h3>
      <ul className="d-lines">
        {detail.lines.map((l) => (
          <li key={l.lineRef}>
            <span>
              <bdi>{l.lineName}</bdi>
            </span>
            <span className="d-muted d-num">× {fmtQty(l.quantity)}</span>
            <span className="d-num">
              {fmtAmount(l.lineAmount, 2)} {l.currencyCode}
            </span>
          </li>
        ))}
      </ul>
      <p className="d-sales-total">
        <b>{c.totalLabel}</b> <Amt value={item.posTotal} code={item.currencyCode} />
      </p>
    </div>
  );
}

function Destinations({
  c,
  item,
  allowed,
}: Readonly<{ c: SalesCopy; item: Detail["summary"]; allowed: ReadonlySet<string> }>) {
  return (
    <div className="d-sales-links">
      {allowed.has("/shift-closes") ? (
        <Link
          className="d-btn d-btn--text"
          to={shiftClosesHref({ storeRef: item.storeRef, businessDate: item.businessDate })}
        >
          {c.shiftCloses}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ) : null}
      {allowed.has("/sales") ? (
        <Link className="d-btn d-btn--text" to={`/sales/${item.saleRef}`}>
          {c.openFull}
          <Ic name="arrow" size="sm" flip />
        </Link>
      ) : null}
    </div>
  );
}

function DetailBody({
  c,
  detail,
  sys,
  repair,
  allowed,
  linksHref,
  tenantId,
}: Readonly<{
  c: SalesCopy;
  detail: Detail;
  tenantId: string | null;
  sys: boolean;
  repair: Repair;
  allowed: ReadonlySet<string>;
  linksHref: string | null;
}>) {
  const views = sys ? failureViews(detail) : [];
  return (
    <>
      {views.map((v) => (
        <SideBlock
          key={v.side}
          c={c}
          view={v}
          repair={repair}
          timeZone={detail.storeTimezone}
          linksHref={linksHref}
          tenantId={tenantId}
        />
      ))}
      <Outcome c={c} repair={repair} />
      <Facts c={c} detail={detail} />
      <Lines c={c} detail={detail} />
      <Destinations c={c} item={detail.summary} allowed={allowed} />
    </>
  );
}

function PanelHead({
  c,
  item,
  sys,
  onClose,
}: Readonly<{
  c: SalesCopy;
  item: Detail["summary"] | undefined;
  sys: boolean;
  onClose: () => void;
}>) {
  return (
    <div className="d-insp__h">
      <h2 id="d-sales-panel-h">
        {c.recordTitle}
        {item ? (
          <>
            {" · "}
            <bdi className="d-mono">{item.saleNumber ?? "—"}</bdi>
          </>
        ) : null}
      </h2>
      <span className="sp" />
      {sys && item?.erpPostingState === "failed" ? <Pill kind="crit">{c.erpFailed}</Pill> : null}
      <button
        type="button"
        className="d-btn d-btn--quiet d-btn--icon d-btn--sm"
        aria-label={c.close}
        onClick={onClose}
      >
        <Ic name="x" size="sm" />
      </button>
    </div>
  );
}

function panelKeys(onClose: () => void) {
  return (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "Tab" && isSheet()) trapTab(e.currentTarget, e.nativeEvent);
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  };
}

export function RecordPanel({
  c,
  scope,
  sys,
  saleRef,
  storeId,
  allowed,
  onClose,
}: Readonly<Props>): React.JSX.Element {
  const ref = useRef<HTMLElement>(null);
  const read = useSaleDetail(scope, saleRef);
  const repair = usePostingRepair({ scope, saleRef });

  // Declared first, so on close its cleanup lifts `inert` before the focus effect's cleanup runs (RT-1802).
  useSheetContainment(ref);
  // Opening the panel moves focus into it; closing returns it to the row that opened it.
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    return () => {
      document
        .querySelector<HTMLElement>(`a[aria-current="true"].d-sales-reclink`)
        ?.focus({ preventScroll: true });
    };
  }, []);

  // A record of another store than the list on screen is shown as nothing but "not found": no header,
  // number, figures or actions (the active store can change under an open record).
  const detail =
    read.detail && sameStore(read.detail.summary.storeRef, storeId) ? read.detail : undefined;
  const foreign = read.detail !== undefined && detail === undefined;
  // Books › Links, by the nav model's entry and the Links view's own gate (booksAccess).
  const linksHref = canManageMappings(scope.role)
    ? allowedLink("/next/books/links", allowed)
    : null;
  return (
    <aside
      ref={ref}
      className="d-insp d-sales-panel"
      aria-labelledby="d-sales-panel-h"
      tabIndex={-1}
      onKeyDown={panelKeys(onClose)}
    >
      <PanelHead c={c} item={detail?.summary} sys={sys} onClose={onClose} />
      <div className="d-insp__b">
        {read.isLoading ? <Loading c={c} height={160} /> : null}
        {read.error ? (
          <FailurePanel
            c={c}
            failure={{ kind: read.error.kind, requestId: read.error.requestId }}
            retry={read.retry}
          />
        ) : null}
        {foreign ? <FailurePanel c={c} failure={{ kind: "not-found" }} retry={read.retry} /> : null}
        {detail ? (
          <DetailBody
            c={c}
            detail={detail}
            sys={sys}
            repair={repair}
            allowed={allowed}
            linksHref={linksHref}
            tenantId={scope.tenantId}
          />
        ) : null}
      </div>
    </aside>
  );
}
