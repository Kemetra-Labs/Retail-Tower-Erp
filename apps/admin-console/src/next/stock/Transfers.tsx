import { useOverviewSession } from "@/attention/useOverviewPanels";
import { type Locale, useT } from "@/i18n";
import type { ShipmentTransfer, ShipmentTransferState } from "@/lib/inventory-queries";
import { useStoreList } from "@/lib/useStoreList";
import type { PagedState } from "@/stock-core/inventoryRead";
import { TRANSFER_STATES, isNotAvailable, transferStateKey } from "@/stock-core/transferLogic";
import { canWriteTransfers } from "@/stock-core/transferWriteLogic";
import { useCreateTransfer } from "@/stock-core/useTransferWrites";
import { useShipmentTransfers } from "@/stock-core/useTransfers";
import { useMemo } from "react";
import { Link, useLocation, useSearchParams } from "react-router";
import { usePanelDraft } from "../panel/draft";
import { useOpenCreated } from "../panel/useOpenCreated";
import { usePanel } from "../panel/usePanel";
import { ScrollRegion } from "../table";
import { dateTimeLabel, fmtInt } from "../today/format";
import { Panel } from "../today/parts";
import { Button, Pill } from "../ui";
import { TransferCreateSheet } from "./TransferCreateSheet";
import type { StockCopy } from "./copy";
import { CountReadError, NameOrRef } from "./countParts";
import { LoadMore, Loading } from "./parts";
import { proposalFrom } from "./transferProposal";
import { TRANSFER_NEW_PANEL, transferPill, transfersPath } from "./transfersLogic";
import "./transfers.css";

/**
 * RT-1755 (W3a) Stock > Transfers in VNext, on the classic shipment-Transfer reads and create
 * (RT-1515): the tenant's Transfers newest first, keyset paged (Load more keeps the rows when a
 * later page fails), a state filter, and "New transfer" in the side sheet. Until shipment transfers
 * are switched on the API answers its non-disclosing 404, which reads as "not available", never as
 * an empty list. The API decides each store (a store manager sees only Transfers touching its
 * stores). Approve, dispatch, receive and close stay on the current console until W3b.
 */

const OPENER = "d-transfer-new";
const LIST_H = "d-transfer-list-h";

/** Store id → name from the tenant's store list (every store, not only the caller's). */
export function useStoreNames(tenantId: string | null): ReadonlyMap<string, string> {
  const { result } = useStoreList(tenantId);
  return useMemo(() => {
    const rows = result?.kind === "rows" ? result.rows : [];
    return new Map(rows.map((s) => [s.id, s.name]));
  }, [result]);
}

export function TransferStatePill({ state }: Readonly<{ state: string }>): React.JSX.Element {
  const t = useT();
  return <Pill kind={transferPill(state)}>{t(transferStateKey(state))}</Pill>;
}

function Row({
  row,
  names,
  locale,
}: Readonly<{ row: ShipmentTransfer; names: ReadonlyMap<string, string>; locale: Locale }>) {
  const t = useT();
  return (
    <tr>
      <th scope="row">
        <Link className="d-count-rowlink" to={transfersPath(row.id)}>
          <span className="d-tnum">{dateTimeLabel(row.createdAt, locale)}</span>
        </Link>
      </th>
      <td className="d-transfer-route">
        {t.rich("transfers.route", {
          source: <NameOrRef id={row.sourceStoreId} name={names.get(row.sourceStoreId)} />,
          destination: (
            <NameOrRef id={row.destinationStoreId} name={names.get(row.destinationStoreId)} />
          ),
        })}
      </td>
      <td>
        <TransferStatePill state={row.state} />
      </td>
      <td className="r">
        <span className="d-num">{fmtInt(row.lines.length)}</span>
      </td>
      <td className="r d-hide-sm">
        <span className="d-num">{fmtInt(row.receiptCount)}</span>
      </td>
    </tr>
  );
}

function Filter({
  value,
  onChange,
}: Readonly<{
  value: ShipmentTransferState | "";
  onChange: (v: ShipmentTransferState | "") => void;
}>) {
  const t = useT();
  return (
    <label className="d-input d-count-filter">
      <span className="d-muted">{t("transfers.filter.state")}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as ShipmentTransferState | "")}
      >
        <option value="">{t("transfers.filter.state.all")}</option>
        {TRANSFER_STATES.map((st) => (
          <option key={st} value={st}>
            {t(transferStateKey(st))}
          </option>
        ))}
      </select>
    </label>
  );
}

function TransferTable({
  rows,
  names,
  locale,
}: Readonly<{
  rows: readonly ShipmentTransfer[];
  names: ReadonlyMap<string, string>;
  locale: Locale;
}>) {
  const t = useT();
  return (
    <ScrollRegion caption={t("transfers.list.caption")}>
      <table className="d-table">
        <caption className="d-sr">{t("transfers.list.caption")}</caption>
        <thead>
          <tr>
            <th>{t("transfers.list.col.created")}</th>
            <th>{t("transfers.list.col.route")}</th>
            <th>{t("transfers.list.col.state")}</th>
            <th className="r">{t("transfers.list.col.lines")}</th>
            <th className="r d-hide-sm">{t("transfers.list.col.receipts")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={row.id} row={row} names={names} locale={locale} />
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

const LIST_KEYS = { failed: "transfers.list.loadFailed", notFound: "transfers.notFound" } as const;

interface ListProps {
  s: StockCopy;
  list: PagedState<ShipmentTransfer>;
  filtered: boolean;
  names: ReadonlyMap<string, string>;
  locale: Locale;
}

/** The rows read so far, a failed later page (the rows stay) and Load more. */
function Loaded({ s, list, names, locale }: Readonly<Omit<ListProps, "filtered">>) {
  const t = useT();
  return (
    <>
      <TransferTable rows={list.rows} names={names} locale={locale} />
      {list.inlineError ? (
        <div className="d-stock-pad">
          <CountReadError
            error={list.inlineError}
            keys={LIST_KEYS}
            retry={list.retry}
            retryLabel={s.retry}
          />
        </div>
      ) : null}
      <LoadMore c={s} list={list} label={t("transfers.list.loadMore")} />
    </>
  );
}

function ListBody({ s, list, filtered, names, locale }: Readonly<ListProps>): React.JSX.Element {
  const t = useT();
  if (list.isLoading) return <Loading c={s} height={160} />;
  if (isNotAvailable(list.error)) {
    return (
      <div className="d-empty">
        <h3>{t("transfers.notAvailable")}</h3>
        <p>{t(filtered ? "transfers.notAvailable.filtered" : "transfers.notAvailable.hint")}</p>
      </div>
    );
  }
  if (list.error) {
    return (
      <div className="d-stock-pad">
        <CountReadError
          error={list.error}
          keys={LIST_KEYS}
          retry={list.retry}
          retryLabel={s.retry}
        />
      </div>
    );
  }
  if (list.rows.length === 0 && !list.hasMore) {
    return (
      <p className="d-muted d-stock-pad">
        {filtered ? t("transfers.list.emptyFiltered") : t("transfers.list.empty")}
      </p>
    );
  }
  return <Loaded s={s} list={list} names={names} locale={locale} />;
}

function List({
  s,
  names,
  locale,
}: Readonly<{ s: StockCopy; names: ReadonlyMap<string, string>; locale: Locale }>) {
  const t = useT();
  const scope = useOverviewSession();
  const [params, setParams] = useSearchParams();
  const raw = params.get("state") ?? "";
  const state = (TRANSFER_STATES as readonly string[]).includes(raw)
    ? (raw as ShipmentTransferState)
    : "";
  const setState = (v: ShipmentTransferState | "") => {
    const next = new URLSearchParams(params);
    if (v) next.set("state", v);
    else next.delete("state");
    setParams(next, { replace: true });
  };
  const list = useShipmentTransfers(scope, state ? { state } : {});
  return (
    <Panel
      id={LIST_H}
      title={t("transfers.list.title")}
      aside={<Filter value={state} onChange={setState} />}
    >
      <ListBody s={s} list={list} filtered={Boolean(state)} names={names} locale={locale} />
    </Panel>
  );
}

export function Transfers({ s, locale }: Readonly<{ s: StockCopy; locale: Locale }>) {
  const t = useT();
  const scope = useOverviewSession();
  const canWrite = canWriteTransfers(scope.role);
  const shows = (v: string) => v === TRANSFER_NEW_PANEL && canWrite;
  const focus = useMemo(() => ({ [TRANSFER_NEW_PANEL]: { opener: OPENER, fallback: LIST_H } }), []);
  const panel = usePanel(focus, shows);
  const draft = usePanelDraft(panel, shows);
  // Held by the page, not the sheet: a draft restored after Back retries with the same key.
  const create = useCreateTransfer();
  const openCreated = useOpenCreated(TRANSFER_NEW_PANEL);
  const names = useStoreNames(scope.tenantId);
  // RTV-65: only the entry a Reorder suggestion opened carries one; "New transfer" starts empty.
  const proposal = proposalFrom(useLocation().state);
  return (
    <>
      <div className="d-count-head">
        <h2 className="d-count-title">{t("transfers.title")}</h2>
        {canWrite ? (
          <Button id={OPENER} variant="primary" onClick={() => panel.open(TRANSFER_NEW_PANEL)}>
            {t("transfers.create.open")}
          </Button>
        ) : null}
      </div>
      <p className="d-muted d-count-notes">
        {t(canWrite ? "transfers.note.writesAll" : "transfers.note.readOnly")}{" "}
        {t("transfers.note.inTransit")}
      </p>
      <List s={s} names={names} locale={locale} />
      {panel.panel === TRANSFER_NEW_PANEL && canWrite && scope.tenantId ? (
        <TransferCreateSheet
          s={s}
          write={create}
          draft={draft}
          panel={TRANSFER_NEW_PANEL}
          proposal={proposal}
          onClose={panel.close}
          onCreated={(id) => openCreated(transfersPath(id))}
        />
      ) : null}
    </>
  );
}
