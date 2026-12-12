import { useLocale, useT } from "@/i18n";
import type {
  AuditTimelineEntry,
  NeedsRepairItem,
  SaleSyncStatus,
} from "@/lib/sale-sync-ops-queries";
import {
  classificationKey,
  eventKey,
  isKnownEvent,
  isRepairable,
  reasonKey,
  syncStatusView,
} from "@/sales-core/saleSyncLogic";
import {
  useNeedsRepairList,
  useSaleAuditTimeline,
  useSaleSyncStatus,
} from "@/sales-core/useSaleSync";
import type { SaleScope } from "@/sales-core/useSales";
import { Link } from "react-router";
import { dateTimeLabel } from "../today/format";
import { Inspector } from "./Inspector";
import { QueueBody, QueueLayout, type QueueProps, type QueueRowProps, RefCells } from "./Queue";
import { SaleRepairAction } from "./SaleRepairAction";
import type { BooksCopy } from "./copy";
import * as rules from "./logic";
import { BadgePill, FailureBlock, Loading, Mono } from "./parts";

/**
 * RT-1785 (Books B1) the Repair view (RT-1746 plan 2.4, D4): the server's NEEDS_REPAIR queue
 * (`consoleListNeedsRepair`), newest first with Load more, and an inspector (`?sel=<saleRef>`) with
 * the sale's sync status and redacted timeline. W1 (RT-1786) adds the repair request in the
 * inspector while the status is repairable. "Synced" is never "posted" (RT-642).
 */
interface Props extends QueueProps {
  allowed: ReadonlySet<string>;
}

/** RT-1805: a reason in words; a label outside the known set stays its code. */
function ReasonText({ code }: Readonly<{ code: string }>) {
  const t = useT();
  const key = reasonKey(code);
  return key ? <>{t(key)}</> : <Mono value={code} />;
}

function Row({ c, item, stores, selected, params }: Readonly<QueueRowProps<NeedsRepairItem>>) {
  const t = useT();
  const locale = useLocale();
  return (
    <tr data-sel={selected ? "" : undefined}>
      <RefCells
        c={c}
        linkClass="d-books-reclink"
        params={params}
        recordRef={item.saleRef}
        externalId={item.externalId}
        label={c.repairOpen(item.externalId)}
        selected={selected}
        stores={stores}
        storeId={item.storeId}
      />
      <td className="d-hide-sm">
        <ReasonText code={item.reasonCode} />
      </td>
      <td className="d-hide-sm">
        <span className="d-tnum">
          {item.retryCount ?? <span className="d-muted">{t("saleSync.value.notRecorded")}</span>}
        </span>
      </td>
      <td>
        <span className="d-tnum">{dateTimeLabel(item.quarantinedAt, locale)}</span>
      </td>
    </tr>
  );
}

function StatusBlock({
  c,
  scope,
  status,
  allowed,
  saleRef,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  status: SaleSyncStatus;
  allowed: ReadonlySet<string>;
  saleRef: string;
}>) {
  const t = useT();
  const locale = useLocale();
  const view = syncStatusView(status.syncStatus);
  const dead = status.deadLetter;
  return (
    <>
      <dl className="d-kv">
        <dt>{t("saleSync.field.status")}</dt>
        <dd>
          <BadgePill view={view} />
        </dd>
        <dt>{t("saleSync.field.externalId")}</dt>
        <dd>
          <Mono value={status.externalId} />
        </dd>
        <dt>{t("saleSync.field.source")}</dt>
        <dd>
          <Mono value={status.sourceSystem} />
        </dd>
        <dt>{t("saleSync.field.processedAt")}</dt>
        <dd className="d-tnum">
          {status.processedAt
            ? dateTimeLabel(status.processedAt, locale)
            : t("saleSync.processedAt.none")}
        </dd>
      </dl>
      <p className="d-muted">{t(view.meaningKey)}</p>
      {dead ? (
        <>
          <h3 className="d-h3">{t("saleSync.deadLetter.title")}</h3>
          <dl className="d-kv">
            <dt>{t("saleSync.field.classification")}</dt>
            <dd>{t(classificationKey(dead.classification))}</dd>
            <dt>{t("saleSync.field.reason")}</dt>
            <dd>
              <ReasonText code={dead.reasonCode} />
            </dd>
            <dt>{t("saleSync.field.reasonCode")}</dt>
            <dd>
              <Mono value={dead.reasonCode} />
            </dd>
            <dt>{t("saleSync.field.retryCount")}</dt>
            <dd className="d-num">{dead.retryCount}</dd>
            <dt>{t("saleSync.field.quarantinedAt")}</dt>
            <dd className="d-tnum">{dateTimeLabel(dead.quarantinedAt, locale)}</dd>
            <dt>{t("saleSync.field.resolvedAt")}</dt>
            <dd className="d-tnum">
              {dead.resolvedAt
                ? dateTimeLabel(dead.resolvedAt, locale)
                : t("saleSync.deadLetter.open")}
            </dd>
          </dl>
        </>
      ) : (
        <p className="d-muted">{t("saleSync.deadLetter.none")}</p>
      )}
      <SaleRepairAction
        c={c}
        scope={scope}
        saleRef={saleRef}
        externalId={status.externalId}
        repairable={isRepairable(status)}
      />
      {allowed.has("/sales") ? (
        <p>
          <Link to={`/sales/${saleRef}`}>{c.openSale}</Link>
        </p>
      ) : null}
    </>
  );
}

function TimelineRow({ entry }: Readonly<{ entry: AuditTimelineEntry }>) {
  const t = useT();
  const locale = useLocale();
  return (
    <li>
      <span className="d-tnum">{dateTimeLabel(entry.at, locale)}</span>
      <span>
        {t(eventKey(entry.event))}
        {isKnownEvent(entry.event) ? null : (
          <>
            {" "}
            <Mono value={entry.event} />
          </>
        )}
      </span>
    </li>
  );
}

function Timeline({
  c,
  timeline,
}: Readonly<{ c: BooksCopy; timeline: ReturnType<typeof useSaleAuditTimeline> }>) {
  const t = useT();
  const entries = timeline.data?.entries ?? [];
  return (
    <section aria-labelledby="d-books-tl-h">
      <h3 id="d-books-tl-h" className="d-h3">
        {c.timelineTitle}
      </h3>
      <p className="d-muted">{t("saleSync.timeline.sub")}</p>
      {timeline.isLoading ? <Loading c={c} height={80} /> : null}
      {timeline.error ? (
        <FailureBlock c={c} failure={timeline.error} retry={timeline.retry} />
      ) : null}
      {timeline.data && entries.length === 0 ? (
        <p className="d-muted">{t("saleSync.timeline.empty")}</p>
      ) : null}
      {entries.length > 0 ? (
        <ol className="d-books-timeline">
          {entries.map((entry, i) => (
            // Entries carry no id; the server's order and time identify them.
            <TimelineRow key={`${i}-${entry.at}`} entry={entry} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function SaleInspector({
  c,
  scope,
  saleRef,
  storeId,
  allowed,
  onClose,
}: Readonly<{
  c: BooksCopy;
  scope: SaleScope;
  saleRef: string;
  storeId: string;
  allowed: ReadonlySet<string>;
  onClose: () => void;
}>) {
  const valid = rules.isRecordRef(saleRef);
  // A malformed reference is never sent: the hooks get a key that is never read.
  const status = useSaleSyncStatus({
    scope: valid ? scope : { ...scope, tenantId: null },
    saleRef,
  });
  const timeline = useSaleAuditTimeline({
    scope: valid ? scope : { ...scope, tenantId: null },
    saleRef,
  });
  // With a store filter, nothing shows until the status read confirms the sale is of that store.
  const { shown, hidden } = rules.inspectorView(valid, storeId, status.data?.storeId);
  return (
    <Inspector
      c={c}
      title={c.statusTitle}
      reference={shown ? status.data?.externalId : undefined}
      linkClass="d-books-reclink"
      onClose={onClose}
    >
      {hidden ? <p className="d-muted">{c.notAvailable}</p> : null}
      {valid && status.isLoading ? <Loading c={c} height={160} /> : null}
      {status.error ? <FailureBlock c={c} failure={status.error} retry={status.retry} /> : null}
      {status.inlineError ? (
        <FailureBlock c={c} failure={status.inlineError} retry={status.retry} />
      ) : null}
      {shown && status.data ? (
        <StatusBlock c={c} scope={scope} status={status.data} allowed={allowed} saleRef={saleRef} />
      ) : null}
      {shown ? <Timeline c={c} timeline={timeline} /> : null}
    </Inspector>
  );
}

export function Repair({
  c,
  scope,
  storeId,
  valid,
  stores,
  params,
  set,
  allowed,
}: Readonly<Props>): React.JSX.Element {
  const t = useT();
  const list = useNeedsRepairList({ scope, storeId, enabled: valid });
  const sel = params.get("sel");
  return (
    <QueueLayout
      id="d-books-repair-h"
      title={c.repairTitle}
      note={c.repairNote}
      other={["/next/books/refused", c.otherQueueRefused]}
      inspector={
        sel ? (
          <SaleInspector
            key={sel}
            c={c}
            scope={scope}
            saleRef={sel}
            storeId={storeId}
            allowed={allowed}
            onClose={() => set({ sel: null }, true)}
          />
        ) : null
      }
    >
      <QueueBody
        c={c}
        list={list}
        enabled={valid}
        notFound={c.storeNotAvailable}
        caption={c.repairTitle}
        empty={
          <div className="d-empty">
            <h3>{storeId ? c.repairEmptyStore : c.repairEmpty}</h3>
            <p>{t("saleSync.list.emptyHint")}</p>
          </div>
        }
        head={[
          t("saleSync.col.externalId"),
          c.store,
          [t("saleSync.col.reason"), "d-hide-sm"],
          [t("saleSync.col.retries"), "d-hide-sm"],
          t("saleSync.col.quarantinedAt"),
        ]}
        row={(item) => (
          <Row
            key={item.saleRef}
            c={c}
            item={item}
            stores={stores}
            selected={rules.sameRef(sel, item.saleRef)}
            params={params}
          />
        )}
      />
    </QueueLayout>
  );
}
