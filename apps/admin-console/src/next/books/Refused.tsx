import { type T, useLocale, useT } from "@/i18n";
import type { QuarantinedSale } from "@/lib/sale-quarantine-queries";
import { lastRepairKey, quarantineStateView, reasonKindKey } from "@/sales-core/quarantineLogic";
import { useQuarantineList, useQuarantinedSale } from "@/sales-core/useQuarantine";
import type { SaleScope } from "@/sales-core/useSales";
import { Link } from "react-router";
import { dateTimeLabel } from "../today/format";
import type { ScopeStoreRow } from "../types";
import { Inspector } from "./Inspector";
import { QueueBody, QueueLayout, type QueueProps, type QueueRowProps, RefCells } from "./Queue";
import { RefusedActions } from "./RefusedActions";
import type { BooksCopy } from "./copy";
import { isRecordRef, outsideStore, sameRef } from "./logic";
import { BadgePill, FailureBlock, Loading, Mono, StoreName, Total } from "./parts";

/**
 * RT-1785 (Books B1) the Refused view (RT-1746 plan 2.5): sales a till could not send
 * (`consoleListQuarantinedSales`), with the `?state=` filter (none = the open queue), an inspector
 * (`?sel=<quarantineRef>`) and a full record page (`/next/books/refused/<ref>`). This is not the
 * Repair queue (sales the server captured whose sync stopped); the two stay apart (RT-1312). A state
 * this build does not know is shown as unknown and offers nothing. W1 (RT-1786) adds recording the
 * sale and closing it without recording, for an open item only. A written-off sale created no sale, no
 * posting and no stock effect; the copy never says it was posted or lost.
 */

/** The four states the contract lists, in the order the filter offers them. */
export const STATE_OPTIONS = [
  ["open", "saleQuarantine.state.open"],
  ["captured", "saleQuarantine.state.captured"],
  ["already-captured", "saleQuarantine.state.alreadyCaptured"],
  ["written-off", "saleQuarantine.state.writtenOff"],
] as const;

function Row({ c, item, stores, selected, params }: Readonly<QueueRowProps<QuarantinedSale>>) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr data-sel={selected ? "" : undefined}>
      <RefCells
        c={c}
        linkClass="d-books-qlink"
        params={params}
        recordRef={item.quarantineRef}
        externalId={item.externalId}
        label={c.refusedOpen(item.externalId)}
        selected={selected}
        stores={stores}
        storeId={item.storeId}
      />
      <td className="d-hide-sm">{t(reasonKindKey(item.reasonKind))}</td>
      <td className="r">
        <Total c={c} item={item} />
      </td>
      <td>
        <BadgePill view={quarantineStateView(item.state)} />
      </td>
      <td className="d-hide-sm">
        <span className="d-tnum">{dateTimeLabel(item.receivedAt, locale)}</span>
      </td>
    </tr>
  );
}

function lastRepairLabel(t: T, outcome: string): string {
  return t(lastRepairKey(outcome));
}

/** One item's facts: state and meaning, the till's claim, the sale summary and its history. */
function RefusedFacts({
  c,
  scope,
  item,
  stores,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  item: QuarantinedSale;
  stores: readonly ScopeStoreRow[];
}>) {
  const t = useT();
  const locale = useLocale();
  const view = quarantineStateView(item.state);
  const { summary, writeOff, lastRepair } = item;
  return (
    <>
      <section aria-labelledby="d-books-q-item">
        <h3 id="d-books-q-item" className="d-h3">
          {c.factsTitle}
        </h3>
        <dl className="d-kv">
          <dt>{t("saleQuarantine.field.state")}</dt>
          <dd>
            <BadgePill view={view} />
          </dd>
          <dt>{t("saleQuarantine.field.store")}</dt>
          <dd>
            <StoreName c={c} stores={stores} id={item.storeId} />
          </dd>
          <dt>{t("saleQuarantine.field.device")}</dt>
          <dd>
            <Mono value={item.deviceId} />
          </dd>
          <dt>{t("saleQuarantine.field.externalId")}</dt>
          <dd>
            <Mono value={item.externalId} />
          </dd>
          <dt>{t("saleQuarantine.field.receivedAt")}</dt>
          <dd className="d-tnum">{dateTimeLabel(item.receivedAt, locale)}</dd>
        </dl>
        <p className="d-muted">{t(view.meaningKey)}</p>
      </section>
      <section aria-labelledby="d-books-q-till">
        <h3 id="d-books-q-till" className="d-h3">
          {c.tillTitle}
        </h3>
        <dl className="d-kv">
          <dt>{t("saleQuarantine.field.reason")}</dt>
          <dd>{t(reasonKindKey(item.reasonKind))}</dd>
          <dt>{t("saleQuarantine.field.tillStatus")}</dt>
          <dd>
            {item.tillHttpStatus === null ? (
              c.notRecorded
            ) : (
              <Mono value={`${item.tillHttpStatus}`} />
            )}
          </dd>
          <dt>{t("saleQuarantine.field.tillCode")}</dt>
          <dd>{item.tillErrorCode ? <Mono value={item.tillErrorCode} /> : c.notRecorded}</dd>
          <dt>{t("saleQuarantine.field.tillRecordedAt")}</dt>
          <dd className="d-tnum">{dateTimeLabel(item.tillRecordedAt, locale)}</dd>
        </dl>
      </section>
      <section aria-labelledby="d-books-q-sale">
        <h3 id="d-books-q-sale" className="d-h3">
          {c.saleTitle}
        </h3>
        <dl className="d-kv">
          <dt>{t("saleQuarantine.field.occurredAt")}</dt>
          <dd className="d-tnum">
            {summary.occurredAt ? dateTimeLabel(summary.occurredAt, locale) : c.notRecorded}
          </dd>
          <dt>{t("saleQuarantine.field.total")}</dt>
          <dd>
            <Total c={c} item={item} />
          </dd>
          <dt>{t("saleQuarantine.field.lineCount")}</dt>
          <dd className="d-num">{summary.lineCount ?? c.notRecorded}</dd>
        </dl>
        <p className="d-muted">{t("saleQuarantine.summary.hint")}</p>
      </section>
      <section aria-labelledby="d-books-q-hist">
        <h3 id="d-books-q-hist" className="d-h3">
          {c.historyTitle}
        </h3>
        <dl className="d-kv">
          <dt>{t("saleQuarantine.field.repairCount")}</dt>
          <dd className="d-num">{item.repairCount}</dd>
          {lastRepair ? (
            <>
              <dt>{t("saleQuarantine.field.lastRepair")}</dt>
              <dd>
                <span className="d-tnum">{dateTimeLabel(lastRepair.at, locale)}</span>
                {" · "}
                {lastRepairLabel(t, lastRepair.outcome)}
              </dd>
            </>
          ) : null}
          {writeOff ? (
            <>
              <dt>{t("saleQuarantine.field.writtenOffAt")}</dt>
              <dd className="d-tnum">{dateTimeLabel(writeOff.at, locale)}</dd>
              <dt>{t("saleQuarantine.field.writeOffNote")}</dt>
              <dd>
                <bdi dir="auto">{writeOff.note}</bdi>
              </dd>
            </>
          ) : null}
        </dl>
      </section>
      {/* One record's writes: a different record (the record page's next URL) starts clean. */}
      <RefusedActions key={item.quarantineRef} c={c} scope={scope} item={item} stores={stores} />
    </>
  );
}

/** One item read, for the inspector and the record page. A malformed reference is never sent. */
function useRefusedItem(scope: SaleScope, ref: string) {
  const valid = isRecordRef(ref);
  return { valid, read: useQuarantinedSale({ scope, quarantineRef: ref, enabled: valid }) };
}

/** The item's body: loading, "not available" (404 or malformed), an error, or its facts. */
export function RefusedBody({
  c,
  scope,
  quarantineRef,
  stores,
  storeId = "",
  allowed,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  quarantineRef: string;
  stores: readonly ScopeStoreRow[];
  /** The list's store filter: a record of another store is not shown. */
  storeId?: string;
  /** Classic paths this role may open (the kept classic item page is offered only when allowed). */
  allowed: ReadonlySet<string>;
}>): React.JSX.Element {
  const { valid, read } = useRefusedItem(scope, quarantineRef);
  if (!valid || (read.data && outsideStore(storeId, read.data.storeId)))
    return <p className="d-muted">{c.notAvailable}</p>;
  if (read.isLoading) return <Loading c={c} height={200} />;
  if (read.error) return <FailureBlock c={c} failure={read.error} retry={read.retry} />;
  if (!read.data) return <Loading c={c} height={200} />;
  return (
    <>
      {read.inlineError ? (
        <FailureBlock c={c} failure={read.inlineError} retry={read.retry} />
      ) : null}
      <RefusedFacts c={c} scope={scope} item={read.data} stores={stores} />
      {allowed.has("/quarantined-sales") ? (
        <p>
          <Link to={`/quarantined-sales/${encodeURIComponent(read.data.quarantineRef)}`}>
            {c.openRefusedClassic}
          </Link>
        </p>
      ) : null}
    </>
  );
}

interface Props extends QueueProps {
  state: string;
  stateValid: boolean;
  allowed: ReadonlySet<string>;
}

function emptyTitle(c: BooksCopy, storeId: string, state: string): string {
  if (storeId || (state && state !== "open")) return c.refusedEmptyOther;
  return c.refusedEmpty;
}

export function Refused({
  c,
  scope,
  storeId,
  valid,
  stores,
  params,
  set,
  state,
  stateValid,
  allowed,
}: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const enabled = valid && stateValid;
  const list = useQuarantineList({ scope, storeId, state, enabled });
  const sel = params.get("sel");
  return (
    <QueueLayout
      id="d-books-refused-h"
      title={c.refusedTitle}
      note={c.refusedNote}
      other={["/next/books/repair", c.otherQueueRepair]}
      inspector={
        sel ? (
          <Inspector
            key={sel}
            c={c}
            title={c.itemTitle}
            linkClass="d-books-qlink"
            onClose={() => set({ sel: null }, true)}
          >
            <RefusedBody
              c={c}
              scope={scope}
              quarantineRef={sel}
              stores={stores}
              storeId={storeId}
              allowed={allowed}
            />
            {isRecordRef(sel) ? (
              <p>
                <Link to={`/next/books/refused/${sel}`}>{c.openPage}</Link>
              </p>
            ) : null}
          </Inspector>
        ) : null
      }
    >
      <QueueBody
        c={c}
        list={list}
        enabled={enabled}
        disabledText={valid ? c.stateNotAvailable : c.storeNotAvailable}
        notFound={c.storeNotAvailable}
        caption={c.refusedTitle}
        empty={
          <div className="d-empty">
            <h3>{emptyTitle(c, storeId, state)}</h3>
            {storeId || state ? (
              <button
                type="button"
                className="d-btn d-btn--sm"
                onClick={() => set({ store: null, state: null })}
              >
                {c.clearFilters}
              </button>
            ) : null}
          </div>
        }
        head={[
          t("saleQuarantine.col.externalId"),
          c.store,
          [t("saleQuarantine.col.reason"), "d-hide-sm"],
          [t("saleQuarantine.col.total"), "r"],
          t("saleQuarantine.col.state"),
          [t("saleQuarantine.col.receivedAt"), "d-hide-sm"],
        ]}
        row={(item) => (
          <Row
            key={item.quarantineRef}
            c={c}
            item={item}
            stores={stores}
            selected={sameRef(sel, item.quarantineRef)}
            params={params}
          />
        )}
      />
    </QueueLayout>
  );
}
